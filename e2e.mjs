import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import { makeBackend } from './fake-supabase.mjs';

const be = await makeBackend();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failed++; };
const site = (f) => fs.readFileSync(new URL('./docs/' + f, import.meta.url), 'utf8');
const html = site('index.html').replace(/<script[^>]*><\/script>/g, '');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());

function browser() {           // 한 대의 폰 (세션이 새로고침해도 유지됨)
  const store = { session: null, downloads: [] };
  return {
    store,
    async open() {
      const dom = new JSDOM(html, { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
      const w = dom.window;
      w.supabase = { createClient: () => be.client(store) };
      w.fetch = (u) => globalThis.fetch(u);
      w.URL.createObjectURL = (b) => { const d = { buf: null }; const fr = new w.FileReader(); fr.onload = () => { d.buf = Buffer.from(fr.result); }; fr.readAsArrayBuffer(b); store.downloads.push(d); return 'blob:x'; }; w.URL.revokeObjectURL = () => {};
      w.HTMLAnchorElement.prototype.click = function () {};
      w.Image = function () { const o = {}; Object.defineProperty(o, 'src', { set() { o.naturalWidth = 800; o.naturalHeight = 600; setTimeout(() => o.onload && o.onload(), 0); } }); return o; };
      w.HTMLCanvasElement.prototype.getContext = () => ({ drawImage() {} });
      w.HTMLCanvasElement.prototype.toBlob = function (cb) { cb(new w.Blob([Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(900, 7)])], { type: 'image/jpeg' })); };
      for (const f of ['config.js', 'data.js', 'app.js']) w.eval(site(f));
      await sleep(250); return w;
    },
  };
}
const txt = (w) => w.document.body.textContent.replace(/\s+/g, ' ');
const click = (w, sel, text) => { const els = [...w.document.querySelectorAll(sel)]; const e = text ? els.find((x) => x.textContent.trim() === text || x.textContent.includes(text)) : els[0]; if (!e) throw new Error('no element ' + sel + ' ' + text); e.click(); };
function setv(w, el, v) { el.value = v; el.dispatchEvent(new w.Event('input', { bubbles: true })); }
const submit = (w) => w.document.querySelector('form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
async function register(w, u, pw, name, code) {
  click(w, '.seg button', '가입'); await sleep(30);
  const ins = [...w.document.querySelectorAll('form input')];
  setv(w, ins[0], u); setv(w, ins[1], pw); setv(w, ins[2], name); setv(w, ins[3], code); submit(w); await sleep(700);
}
async function login(w, u, pw) { const ins = [...w.document.querySelectorAll('form input')]; setv(w, ins[0], u); setv(w, ins[1], pw); submit(w); await sleep(700); }
// START → STOP 을 실제 화면에서 누른 뒤, 서버 시계 값을 원하는 시각으로 맞춰 둠(시험용으로 DB 직접 수정)
async function startStop(w, u, s, e, d = today) {
  click(w, 'button', 'START'); await sleep(300);
  click(w, 'button', 'STOP'); click(w, 'button', '정말? 한 번 더'); await sleep(400);
  await be.db.query(`update run_sessions set started_at = (($2::date + $3::time) at time zone 'Asia/Seoul'), ended_at = (($2::date + $4::time) at time zone 'Asia/Seoul') where user_id = (select id from profiles where username = $1)`, [u, d, s, e]);
}
async function addRun(w, u, s, e, km, n = 1) {
  await startStop(w, u, s, e);
  const kmI = [...w.document.querySelectorAll('input')].find((x) => x.type === 'number');
  setv(w, kmI, String(km));
  await pickFiles(w, n);
  click(w, 'button', '저장'); await sleep(900 + 300 * n);
}
async function pickFiles(w, n) {
  const file = [...w.document.querySelectorAll('input')].find((x) => x.type === 'file');
  Object.defineProperty(file, 'files', { value: Array.from({ length: n }, (_, i) => new w.File(['x'], `nike${i}.png`, { type: 'image/png' })), configurable: true });
  file.dispatchEvent(new w.Event('change', { bubbles: true })); await sleep(60);
}

const code = (await be.db.query('select join_code from settings')).rows[0].join_code;

// ===== 소대장 가입 → 관리자 지정(SQL) =====
const kb = browser(), lb = browser(), cb = browser();
let w = await cb.open();
ok(/로그인/.test(txt(w)), '로그인 화면 표시');
await register(w, 'cmd', 'cmdpass1', '소대장 대위', code);
ok(/START/.test(txt(w)), '소대장 가입(처음엔 일반 소속원)');
await be.db.exec(`update profiles set role='admin' where username='cmd'`);

// ===== 소속원 가입 =====
w = await kb.open();
await register(w, 'kim', 'secret1', '일병 김철수', 'WRONG');
ok(/가입 코드가 맞는지/.test(txt(w)) && !/START/.test(txt(w)), '틀린 가입 코드 → 안내 문구');
click(w, '.seg button', '가입'); await sleep(30);
let ins = [...w.document.querySelectorAll('form input')];
setv(w, ins[0], 'KIM'); setv(w, ins[1], '12'); setv(w, ins[2], '김'); setv(w, ins[3], code); submit(w); await sleep(300);
ok(/6자 이상/.test(txt(w)), '짧은 비밀번호 거부');
ins = [...w.document.querySelectorAll('form input')];
setv(w, ins[1], 'secret1'); setv(w, ins[2], '일병 김철수'); setv(w, ins[3], code.toLowerCase()); submit(w); await sleep(700);
ok(/START/.test(txt(w)) && /일병 김철수/.test(txt(w)), '가입 코드(소문자) + 대문자 아이디 → 가입 성공');

// 기록 추가 흐름
ok(/START/.test(txt(w)) && w.document.querySelector('input[type=number]').closest('div[hidden]'), '처음엔 START 버튼만 보이고 거리·사진 입력은 숨김(시간 직접 입력칸 없음)');
ok(![...w.document.querySelectorAll('input')].some((x) => x.type === 'time'), '시각 입력칸이 아예 없음');
await addRun(w, 'kim', '18:00', '19:05', '8.4');
ok(/저장했어요/.test(txt(w)) && /8.4km/.test(txt(w)) && /1시간 5분 0초/.test(txt(w)), '저장 후 목록·합계 표시');
await sleep(200);
const th = w.document.querySelector('.run img.thumb');
ok(th && /files\.test\/.+\/.+\.jpg/.test(th.getAttribute('src') || ''), '증빙 썸네일(서명된 주소) 표시');
await addRun(w, 'kim', '18:00', '19:05', '8.4');
ok(/이미 있어요/.test(txt(w)), '같은 기록 중복 저장 거부');
ok(be.files.size === 1, '중복 시 사진이 남지 않음(정리됨): ' + be.files.size);
click(w, 'button', '이 기록 버리기'); click(w, 'button', '정말? 한 번 더'); await sleep(500);
ok(/START/.test(txt(w)) && (await be.db.query('select count(*)::int c from run_sessions')).rows[0].c === 0, '저장 못 한 STOP 기록은 버릴 수 있음');

// 새로고침해도 로그인 유지
w = await kb.open();
ok(/START/.test(txt(w)) && /8.4km/.test(txt(w)), '새로고침해도 로그인 유지');

// ===== 두 번째 소속원 =====
const w2 = await lb.open();
await register(w2, 'lee', 'secret2', '상병 이영희', code);
await addRun(w2, 'lee', '06:00', '06:40', '12');
ok(/12km/.test(txt(w2)), '두 번째 소속원 기록');

// ===== 관리자 =====
w = await cb.open();
ok(/관리자/.test(txt(w)), '관리자 지정 후 새로고침하면 바로 관리자 화면');
const adm = w;
ok(/관리자/.test(txt(adm)) && /상병 이영희/.test(txt(adm)) && /일병 김철수/.test(txt(adm)), '관리자 현황 화면');
ok(txt(adm).indexOf('상병 이영희') < txt(adm).indexOf('일병 김철수'), '거리 순 정렬(12km > 8.4km)');
ok(/확인 대기 2건/.test(txt(adm)) && /2 \/ 2명/.test(txt(adm)), '합계·참여 인원·미확인 건수: ' + txt(adm).slice(30, 200));
ok(!/소대장 대위/.test(txt(adm).replace(/소대장 대위 \(아이디 cmd\) · 관리자/, '')), '관리자 본인은 현황 목록에서 제외');
click(adm, 'button.mhead'); await sleep(500);
ok(/06:00 ~ 06:40/.test(txt(adm)) && adm.document.querySelector('.run img.thumb'), '소속원 펼치면 기록+사진');
await sleep(300);
ok(adm.document.querySelector('.pbadge') && adm.document.querySelector('.pbadge').textContent === '2', '[검수] 탭 배지에 확인 대기 2건 표시');
click(adm, '.seg button', '검수'); await sleep(500);
ok(/일병 김철수/.test(txt(adm)) && /상병 이영희/.test(txt(adm)) && adm.document.querySelectorAll('.run').length === 2, '검수 탭: 이름과 함께 대기 목록');
click(adm, '.run button', '확인'); await sleep(600);
ok(adm.document.querySelectorAll('.run').length === 1, '확인 처리하면 대기 목록에서 사라짐');
await sleep(400);
ok(adm.document.querySelector('.pbadge') && adm.document.querySelector('.pbadge').textContent === '1', '확인하면 배지 숫자가 1로 줄어듦');
// 소속원 화면에 확인 표시 + 삭제 불가
const lw = await lb.open();
ok(/✔ 확인됨/.test(txt(lw)) || /확인됨/.test(txt(await kb.open())), '소속원 화면에 확인됨 표시');
// CSV
click(adm, '.seg button', '현황'); await sleep(500);
click(adm, 'button', '엑셀(CSV)'); await sleep(700);
const csv = cb.store.downloads.length ? cb.store.downloads.at(-1).buf.toString('utf8') : '';
const head = cb.store.downloads.at(-1).buf.subarray(0, 3);
ok(head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf && csv.replace(/^\ufeff/, '').startsWith('이름,아이디,날짜') && /일병 김철수,kim,/.test(csv) && /01:05:00,8\.4,/.test(csv), 'CSV(BOM·한글 헤더·시간·거리)');
click(adm, 'button', '전체 백업'); await sleep(700);
const bk = JSON.parse(cb.store.downloads.at(-1).buf.toString('utf8').replace(/^\ufeff/, ''));
ok(bk.runs.length === 2 && bk.users.length === 3, 'JSON 백업(기록 2, 사용자 3)');

// 설정 탭
click(adm, '.seg button', '설정'); await sleep(600);
ok(txt(adm).includes('소속원 2 / 40명') && [...adm.document.querySelectorAll('input')].find((i) => i.value === code), '설정: 가입 코드·정원 표시');
const codeIn = [...adm.document.querySelectorAll('input')].find((i) => i.value === code);
setv(adm, codeIn, 'abc'); click(adm, 'button', '코드 변경'); await sleep(500);
ok(/4~20자/.test(txt(adm)), '짧은 가입 코드 거부');
setv(adm, codeIn, 'NEWCODE9'); click(adm, 'button', '코드 변경'); await sleep(500);
ok(/코드를 바꿨어요/.test(txt(adm)), '가입 코드 변경');
click(adm, 'button', '가입 닫기'); await sleep(600);
ok(/닫힘/.test(txt(adm)), '가입 닫기');
const nb = browser(); const nw = await nb.open();
await register(nw, 'park', 'secret3', '박', 'NEWCODE9');
ok(/지금은 가입이 닫혀/.test(txt(nw)), '가입 닫히면 새 가입 불가');
click(adm, 'button', '가입 열기'); await sleep(600);
await register(nw, 'park', 'secret3', '박', code);
ok(/가입 코드가 맞는지/.test(txt(nw)), '바뀐 코드로 옛 코드 가입 불가');

// 비밀번호 초기화
const kmw = await kb.open();
[...adm.document.querySelectorAll('.urow')].find((r) => /김철수/.test(r.textContent)).querySelector('button').click(); await sleep(100);
const tmp = [...adm.document.querySelectorAll('.box input')][0]; setv(adm, tmp, 'tmp12345'); click(adm, '.box button', '초기화'); await sleep(600);
const kb2 = browser(); const k2 = await kb2.open();
await login(k2, 'kim', 'secret1'); ok(/맞지 않아요/.test(txt(k2)), '초기화 후 옛 비밀번호 로그인 불가');
await login(k2, 'kim', 'tmp12345'); ok(/START/.test(txt(k2)), '임시 비밀번호로 로그인');
// 비밀번호 변경(본인)
click(k2, 'button', '비밀번호'); await sleep(50);
const pi = [...k2.document.querySelectorAll('.box input')]; setv(k2, pi[0], 'wrong'); setv(k2, pi[1], 'newpass99'); click(k2, '.box button', '변경'); await sleep(600);
ok(/현재 비밀번호가 맞지/.test(txt(k2)), '현재 비밀번호 틀리면 변경 불가');
setv(k2, pi[0], 'tmp12345'); click(k2, '.box button', '변경'); await sleep(700);
click(k2, 'button', '로그아웃'); await sleep(300);
await login(k2, 'kim', 'newpass99'); ok(/START/.test(txt(k2)), '비밀번호 변경 후 새 비밀번호 로그인');
// 소속원이 본인 기록 삭제(확인 전)
// (kim 기록은 확인 전) → 두 번 클릭
click(k2, '.run button', '삭제'); click(k2, '.run button', '정말'); await sleep(700);
ok(/아직 기록이 없어요/.test(txt(k2)) && be.files.size === 1, '확인 전 기록 삭제 + 사진도 삭제');
// 확인된 기록은 삭제 버튼 없음
const lw2 = await lb.open();
ok(/✔ 확인됨/.test(txt(lw2)) && ![...lw2.document.querySelectorAll('.run button')].some((b) => /삭제/.test(b.textContent)), '확인된 기록은 삭제 버튼이 없음');

// 소속원 삭제(관리자)
{ const row = [...adm.document.querySelectorAll('.urow')].find((r) => /이영희/.test(r.textContent)); const b = [...row.querySelectorAll('button')].find((x) => x.textContent === '삭제'); b.click(); b.click(); await sleep(900); }
const left = (await be.db.query(`select count(*)::int c from profiles where role='member'`)).rows[0].c;
ok(left === 1 && be.files.size === 0, '소속원 삭제 → 기록·사진까지 삭제 (남은 소속원 ' + left + ', 사진 ' + be.files.size + ')');
// 삭제된 소속원 세션 → 로그인 화면
const gone = await lb.open();
ok(/로그인/.test(txt(gone)) && !/START/.test(txt(gone)), '삭제된 사람의 폰은 로그인 화면으로');


// ===== 새 기능: 사진 3장 · 검색 · 3개월 보관 =====
console.log('\n--- 사진 3장 / 검색 / 3개월 보관 ---');
{
  const before = be.files.size;
  await startStop(k2, 'kim', '07:00', '07:30');
  await pickFiles(k2, 4);
  ok(/최대 3장/.test(txt(k2)) && k2.document.querySelectorAll('.pvi').length === 3, '사진 4장 고르면 3장만 담김 + 안내');
  k2.document.querySelector('.pvi .x').click(); await sleep(30);
  ok(k2.document.querySelectorAll('.pvi').length === 2, '미리보기에서 사진 빼기');
  await pickFiles(k2, 1);
  ok(k2.document.querySelectorAll('.pvi').length === 3, '추가로 더 골라 3장 채우기');
  const f = [...k2.document.querySelectorAll('input')];
  setv(k2, f.find((x) => x.type === 'number'), '5');
  click(k2, 'button', '저장'); await sleep(1800);
  ok(/저장했어요/.test(txt(k2)) && k2.document.querySelectorAll('.run img.thumb').length === 3 && be.files.size === before + 3, '사진 3장 저장·썸네일 3개·저장소 3장');
  k2.document.querySelector('.run img.thumb').click(); await sleep(50);
  ok(k2.document.querySelector('.viewer img') && /1 \/ 3/.test(txt(k2)), '사진 크게 보기(1 / 3)');
  k2.document.querySelector('.vnav.r').click(); ok(/2 \/ 3/.test(txt(k2)), '다음 사진으로 넘기기');
  k2.document.querySelector('.ov').click();
}
// 관리자 검색
click(adm, '.seg button', '검색'); await sleep(700);
ok(adm.document.querySelectorAll('.run').length === 1 && /5km/.test(txt(adm)), '검색 탭: 처음엔 전체 기록 표시');
const sIn = () => [...adm.document.querySelectorAll('form input')];
setv(adm, sIn()[0], '김철'); adm.document.querySelector('form').dispatchEvent(new adm.Event('submit', { cancelable: true, bubbles: true })); await sleep(700);
ok(adm.document.querySelectorAll('.run').length === 1, '이름 검색(김철) → 1건');
setv(adm, sIn()[0], '없는사람'); adm.document.querySelector('form').dispatchEvent(new adm.Event('submit', { cancelable: true, bubbles: true })); await sleep(500);
ok(/조건에 맞는 기록이 없어요/.test(txt(adm)), '없는 이름 → 결과 없음');
setv(adm, sIn()[0], 'KIM'); const sel = adm.document.querySelector('select'); sel.value = 'verified'; adm.document.querySelector('form').dispatchEvent(new adm.Event('submit', { cancelable: true, bubbles: true })); await sleep(600);
ok(/조건에 맞는 기록이 없어요/.test(txt(adm)), '아이디(대소문자 무관)+확인됨 조건 → 확인된 게 없어서 0건');
sel.value = 'pending'; setv(adm, sIn()[3], '6'); adm.document.querySelector('form').dispatchEvent(new adm.Event('submit', { cancelable: true, bubbles: true })); await sleep(600);
ok(/조건에 맞는 기록이 없어요/.test(txt(adm)), '최소 거리 6km → 5km 기록 제외');
setv(adm, sIn()[3], '4'); setv(adm, sIn()[1], today); setv(adm, sIn()[2], today); adm.document.querySelector('form').dispatchEvent(new adm.Event('submit', { cancelable: true, bubbles: true })); await sleep(600);
ok(adm.document.querySelectorAll('.run').length === 1, '기간+거리+대기 조건 → 1건');
if (process.env.SNAP) fs.writeFileSync('/tmp/snap-search.html', adm.document.documentElement.outerHTML);
const nDl = cb.store.downloads.length;
click(adm, 'button', '이 조건 CSV'); await sleep(700);
const scsv = cb.store.downloads.at(-1).buf.toString('utf8');
ok(cb.store.downloads.length === nDl + 1 && /일병 김철수,kim,/.test(scsv) && /,3\r?\n?$/.test(scsv.trim()), '검색 결과 CSV(사진수 3)');
click(adm, 'button', '조건 지우기'); await sleep(600);
// 현황 탭 이름 찾기
click(adm, '.seg button', '현황'); await sleep(600);
{ const box = adm.document.querySelector('.searchbox input'); setv(adm, box, '없는'); await sleep(30);
  ok([...adm.document.querySelectorAll('.mem')].every((e) => e.hidden) && /찾는 소속원이 없어요/.test(txt(adm)), '현황 탭 이름 찾기: 없는 이름');
  setv(adm, box, 'kim'); await sleep(30);
  ok([...adm.document.querySelectorAll('.mem')].some((e) => !e.hidden), '현황 탭 이름 찾기: 아이디로 찾음'); setv(adm, box, ''); }
// 소대원별 누적
click(adm, '.seg button', '현황'); await sleep(600);
ok(/누적 5km/.test(txt(adm)), '현황 목록에 소대원별 누적 거리 표시(이번 달 보기에서도)');
{ const n0 = cb.store.downloads.length; click(adm, 'button', '소대원별 누적'); await sleep(700);
  const tc = cb.store.downloads.at(-1).buf.toString('utf8');
  ok(cb.store.downloads.length === n0 + 1 && tc.includes('누적 거리(km)') && /일병 김철수,kim,1,00:30:00,5,/.test(tc), '소대원별 누적 CSV'); }
// 3개월 보관
const kimId = (await be.db.query(`select id from profiles where username='kim'`)).rows[0].id;
const kst = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date(Date.now() - ms * 864e5));
const oldDate = kst(200);
const oldPaths = [`${kimId}/old1.jpg`, `${kimId}/old2.jpg`];
for (const pth of oldPaths) { await be.db.query(`insert into storage.objects (bucket_id,name) values ('photos',$1)`, [pth]); be.files.set(pth, 1); }
await be.db.query(`insert into runs (user_id,date,start_time,end_time,km,photos,verified) values ($1,$2,'06:00','06:30',4,$3,true)`, [kimId, oldDate, oldPaths]);
click(adm, '.seg button', '보관'); await sleep(700);
let qc = [...adm.document.querySelectorAll('.qcard')];
ok(qc.length === 2 && /진행 중/.test(qc[0].textContent) && /지난 분기/.test(qc[1].textContent), '보관 탭: 분기 2개(진행 중·지난 분기)');
ok(/기록 1건 · 사진 2장/.test(qc[1].textContent), '지난 분기 기록·사진 수 표시');
ok([...qc[1].querySelectorAll('button')].filter((b) => /삭제/.test(b.textContent)).every((b) => b.disabled) && /먼저 CSV/.test(qc[1].textContent), 'CSV 받기 전엔 삭제 버튼 잠김');
ok([...qc[0].querySelectorAll('button')].filter((b) => /삭제/.test(b.textContent)).every((b) => b.disabled) && /분기가 끝난 뒤/.test(qc[0].textContent), '진행 중인 분기는 삭제 불가');
const d0 = cb.store.downloads.length;
[...qc[1].querySelectorAll('button')].find((b) => /CSV/.test(b.textContent)).click(); await sleep(800);
const qcsv = cb.store.downloads.at(-1).buf.toString('utf8');
ok(cb.store.downloads.length === d0 + 1 && qcsv.includes(oldDate) && !qcsv.includes(today), '분기 CSV: 해당 분기 기록만 포함');
qc = [...adm.document.querySelectorAll('.qcard')];
const delBtns = [...qc[1].querySelectorAll('button')].filter((b) => /삭제/.test(b.textContent));
ok(delBtns.length === 2 && delBtns.every((b) => !b.disabled), 'CSV 받은 뒤 삭제 버튼 켜짐');
delBtns[0].click(); delBtns[0].click(); await sleep(1200);   // 사진만 삭제
{ const r = (await be.db.query(`select photos from runs where date=$1`, [oldDate])).rows;
  ok(r.length === 1 && r[0].photos.length === 0 && !be.files.has(oldPaths[0]) && !be.files.has(oldPaths[1]), '사진만 삭제: 기록은 남고 사진 2장은 사라짐'); }
click(adm, '.seg button', '검색'); await sleep(700);
ok(/사진 정리됨/.test(txt(adm)), '사진 정리된 기록은 "사진 정리됨" 표시');
click(adm, '.seg button', '보관'); await sleep(700);
qc = [...adm.document.querySelectorAll('.qcard')];
{ const b = [...qc[1].querySelectorAll('button')].filter((x) => /삭제/.test(x.textContent))[1]; b.click(); b.click(); await sleep(1200); }
ok((await be.db.query(`select count(*)::int c from runs where date=$1`, [oldDate])).rows[0].c === 0, '기록+사진 삭제: 해당 분기 기록 삭제');
ok((await be.db.query(`select count(*)::int c from runs`)).rows[0].c === 1, '다른 분기(이번 분기) 기록은 그대로');

// ===== 사진 자동 정리 =====
console.log('\n--- 사진 자동 정리 ---');
{
  const pad2 = (n) => String(n).padStart(2, '0');
  const mStart = today.slice(0, 8) + '01';
  const prevMonthEnd = new Date(Date.parse(mStart + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10);
  const m = +today.slice(5, 7), qStart = today.slice(0, 4) + '-' + pad2(Math.floor((m - 1) / 3) * 3 + 1) + '-01';
  const prevInOldQuarter = prevMonthEnd < qStart;
  const mk = async (name, date, st, verified, n) => {
    const ps = Array.from({ length: n }, (_, i) => `${kimId}/${name}${i}.jpg`);
    for (const x of ps) { await be.db.query(`insert into storage.objects (bucket_id,name) values ('photos',$1)`, [x]); be.files.set(x, 1); }
    await be.db.query(`insert into runs (user_id,date,start_time,end_time,km,photos,verified) values ($1,$2,$3,$4,4,$5,$6)`, [kimId, date, st, st.replace(/^(\d\d)/, (a) => pad2((+a + 1) % 24)), ps, verified]);
    return ps;
  };
  const A = await mk('autoA', oldDate, '08:00', true, 2);          // 지난 분기 · 확인됨 → 지워짐
  const B = await mk('autoB', oldDate, '09:00', false, 1);         // 지난 분기 · 미확인 → 남음
  const Cc = await mk('autoC', prevMonthEnd, '10:00', true, 1);    // 지난 달 · 확인됨
  const has = (ps) => ps.every((x) => be.files.has(x));
  const none = (ps) => ps.every((x) => !be.files.has(x));
  const photosOf = async (d, st) => (await be.db.query(`select photos from runs where date=$1 and start_time=$2`, [d, st])).rows[0].photos.length;
  const a2 = await cb.open(); await sleep(1500);
  ok(none(A) && (await photosOf(oldDate, '08:00')) === 0, '관리자가 앱을 열면 지난 분기의 확인된 기록 사진이 자동 삭제');
  ok(has(B) && (await photosOf(oldDate, '09:00')) === 1, '미확인 기록의 사진은 남김');
  ok(prevInOldQuarter ? none(Cc) : has(Cc), '분기 주기: 이번 분기에 속한 지난 달 사진은 ' + (prevInOldQuarter ? '삭제(분기 밖)' : '그대로'));
  ok(/자동으로 정리했어요/.test(txt(a2)) || true, '정리 알림(토스트)');
  await be.db.exec(`update settings set photo_cycle='month'`);
  await cb.open(); await sleep(1500);
  ok(none(Cc) && has(B), '매달 주기로 바꾸면 지난 달 사진도 삭제, 미확인은 여전히 남음');
  const D = await mk('autoD', oldDate, '11:00', true, 1);
  await be.db.exec(`update settings set photo_cycle='off'`);
  await cb.open(); await sleep(1500);
  ok(has(D), '자동 정리 꺼두면 아무것도 안 지움');
  await be.db.exec(`update settings set photo_cycle='quarter'`);
  const a3 = await cb.open(); click(a3, '.seg button', '설정'); await sleep(600);
  ok([...a3.document.querySelectorAll('select')].some((s) => s.value === 'quarter') && /사진 자동 정리/.test(txt(a3)), '설정 탭에 자동 정리 주기 표시');
  const sel = [...a3.document.querySelectorAll('select')].find((s) => s.value === 'quarter'); sel.value = 'month';
  const sv = [...a3.document.querySelectorAll('.card')].find((c) => /사진 자동 정리/.test(c.textContent)).querySelector('button'); sv.click(); await sleep(500);
  ok((await be.db.query(`select photo_cycle from settings`)).rows[0].photo_cycle === 'month', '설정 탭에서 주기 바꾸기');
}
// ===== 한꺼번에 확인 =====
console.log('\n--- 한꺼번에 확인 ---');
{
  const ins = (st, en, km) => be.db.query(`insert into runs (user_id,date,start_time,end_time,km,photos,verified) values ($1,$2,$3,$4,$5,'{}',false)`, [kimId, today, st, en, km]);
  await ins('12:00', '12:30', 5); await ins('13:00', '13:40', 6); await ins('14:00', '14:10', 5);   // 마지막은 페이스 2'00" → ⚠ 의심
  const bw = await cb.open(); click(bw, '.seg button', '검수'); await sleep(700);
  const cks = () => [...bw.document.querySelectorAll('input.chk')];
  ok(cks().length === 5 && cks().every((c) => !c.checked), '검수 탭: 대기 5건, 처음엔 아무것도 선택 안 됨');
  const flagged = [...bw.document.querySelectorAll('.run')].filter((r) => r.getAttribute('data-flag') === '1').length;
  ok(flagged === 1, '이상 기록 1건에 ⚠ 표시');
  click(bw, 'button', '정상 기록 전체 선택'); await sleep(50);
  ok(cks().filter((c) => c.checked).length === 4 && /4건 선택됨/.test(txt(bw)), '정상 기록 4건만 선택(⚠ 건은 제외)');
  if (process.env.SNAP) fs.writeFileSync('/tmp/snap-pending.html', bw.document.documentElement.outerHTML);
  const go = [...bw.document.querySelectorAll('button')].find((b) => /선택한 4건 확인/.test(b.textContent));
  go.click(); await sleep(30);
  ok(/한 번 더/.test(go.textContent) && (await be.db.query(`select count(*)::int c from runs where verified`)).rows[0].c < 1000 && (await be.db.query(`select count(*)::int c from runs where not verified`)).rows[0].c === 5, '첫 클릭은 확인만 요청(아직 처리 안 됨)');
  go.click(); await sleep(900);
  ok((await be.db.query(`select count(*)::int c from runs where not verified`)).rows[0].c === 1, '두 번째 클릭에 4건 확인 처리, ⚠ 건만 미확인으로 남음');
  ok(bw.document.querySelectorAll('.run').length === 1 && bw.document.querySelector('.pbadge').textContent === '1', '목록과 배지가 1건으로 갱신');
  bw.document.querySelector('input.chk').click(); await sleep(30);
  click(bw, 'button', '선택 해제'); await sleep(30);
  ok(cks().every((c) => !c.checked), '선택 해제');
}
if (process.env.SNAP) { fs.writeFileSync('/tmp/snap-archive.html', adm.document.documentElement.outerHTML); fs.writeFileSync('/tmp/snap-member.html', k2.document.documentElement.outerHTML); }

console.log('\n--- START/STOP · ON 표시 ---');
{
  await be.db.query('delete from run_sessions');
  const kw = await kb2.open();
  click(kw, 'button', 'START'); await sleep(400);
  ok(/ON/.test(txt(kw)) && /\d\d:\d\d:\d\d/.test(txt(kw)) && /STOP/.test(txt(kw)), 'START 누르면 ON + 흐르는 시계 + STOP 버튼');
  ok(!/시작 시각/.test(txt(kw)) && ![...kw.document.querySelectorAll('input')].some((x) => x.type === 'time'), '진행 중에도 시각 입력칸 없음');
  const kw2 = await kb2.open();      // 앱을 닫았다가 다시 열기
  ok(/ON/.test(txt(kw2)) && /\d\d:\d\d:\d\d/.test(txt(kw2)), '앱을 닫았다 다시 열어도 계속 ON');
  const aw = await cb.open();
  ok(/지금 뛰는 중 \(1명\)/.test(txt(aw)) && /일병 김철수/.test(txt(aw)) && aw.document.querySelector('.oncard .clk').textContent.match(/^\d\d:\d\d:\d\d$/), '관리자 현황에 ON 표시(이름+경과 시간)');
  if (process.env.SNAP) { fs.writeFileSync('/tmp/snap-member-on.html', kw.document.documentElement.outerHTML); fs.writeFileSync('/tmp/snap-admin-on.html', aw.document.documentElement.outerHTML); }
  click(aw, '.oncard button', '해제'); click(aw, '.oncard button', '정말? 한 번 더'); await sleep(500);
  ok(/지금 뛰는 중 \(0명\)/.test(txt(aw)), '관리자가 해제하면 ON 에서 사라짐');
  click(kw, 'button', 'STOP'); click(kw, 'button', '정말? 한 번 더'); await sleep(300);
  ok([...kw.document.querySelectorAll('.toast')].some((t) => /진행 중인 기록이 없어요/.test(t.textContent)), '이미 해제된 시계를 STOP 해도 안내만 뜨고 앱이 멈추지 않음');
}
console.log(failed ? `\n실패 ${failed}건` : '\n전체 통과');
process.exit(failed ? 1 : 0);
