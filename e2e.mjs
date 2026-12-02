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
async function addRun(w, s, e, km) {
  const f = [...w.document.querySelectorAll('input')];
  const [start, end] = f.filter((x) => x.type === 'time'), kmI = f.find((x) => x.type === 'number'), file = f.find((x) => x.type === 'file');
  setv(w, start, s); setv(w, end, e); setv(w, kmI, String(km));
  Object.defineProperty(file, 'files', { value: [new w.File(['x'], 'nike.png', { type: 'image/png' })], configurable: true });
  click(w, 'button', '저장'); await sleep(900);
}

const code = (await be.db.query('select join_code from settings')).rows[0].join_code;

// ===== 소대장 가입 → 관리자 지정(SQL) =====
const kb = browser(), lb = browser(), cb = browser();
let w = await cb.open();
ok(/로그인/.test(txt(w)), '로그인 화면 표시');
await register(w, 'cmd', 'cmdpass1', '소대장 대위', code);
ok(/기록 추가/.test(txt(w)), '소대장 가입(처음엔 일반 소속원)');
await be.db.exec(`update profiles set role='admin' where username='cmd'`);

// ===== 소속원 가입 =====
w = await kb.open();
await register(w, 'kim', 'secret1', '일병 김철수', 'WRONG');
ok(/가입 코드가 맞는지/.test(txt(w)) && !/기록 추가/.test(txt(w)), '틀린 가입 코드 → 안내 문구');
click(w, '.seg button', '가입'); await sleep(30);
let ins = [...w.document.querySelectorAll('form input')];
setv(w, ins[0], 'KIM'); setv(w, ins[1], '12'); setv(w, ins[2], '김'); setv(w, ins[3], code); submit(w); await sleep(300);
ok(/6자 이상/.test(txt(w)), '짧은 비밀번호 거부');
ins = [...w.document.querySelectorAll('form input')];
setv(w, ins[1], 'secret1'); setv(w, ins[2], '일병 김철수'); setv(w, ins[3], code.toLowerCase()); submit(w); await sleep(700);
ok(/기록 추가/.test(txt(w)) && /일병 김철수/.test(txt(w)), '가입 코드(소문자) + 대문자 아이디 → 가입 성공');

// 기록 추가 흐름
click(w, 'button', '저장'); await sleep(50);
ok(/날짜와 시작/.test(txt(w)), '빈 입력 검사');
await addRun(w, '18:00', '19:05', '8.4');
ok(/저장했어요/.test(txt(w)) && /8.4km/.test(txt(w)) && /1시간 5분 0초/.test(txt(w)), '저장 후 목록·합계 표시');
await sleep(200);
const th = w.document.querySelector('.run img.thumb');
ok(th && /files\.test\/.+\/.+\.jpg/.test(th.getAttribute('src') || ''), '증빙 썸네일(서명된 주소) 표시');
await addRun(w, '18:00', '19:05', '8.4');
ok(/이미 있어요/.test(txt(w)), '같은 기록 중복 저장 거부');
ok(be.files.size === 1, '중복 시 사진이 남지 않음(정리됨): ' + be.files.size);

// 새로고침해도 로그인 유지
w = await kb.open();
ok(/기록 추가/.test(txt(w)) && /8.4km/.test(txt(w)), '새로고침해도 로그인 유지');

// ===== 두 번째 소속원 =====
const w2 = await lb.open();
await register(w2, 'lee', 'secret2', '상병 이영희', code);
await addRun(w2, '06:00', '06:40', '12');
ok(/12km/.test(txt(w2)), '두 번째 소속원 기록');

// ===== 관리자 =====
w = await cb.open();
ok(/관리자/.test(txt(w)), '관리자 지정 후 새로고침하면 바로 관리자 화면');
const adm = w;
ok(/관리자/.test(txt(adm)) && /상병 이영희/.test(txt(adm)) && /일병 김철수/.test(txt(adm)), '관리자 현황 화면');
ok(txt(adm).indexOf('상병 이영희') < txt(adm).indexOf('일병 김철수'), '거리 순 정렬(12km > 8.4km)');
ok(/확인 대기 2건/.test(txt(adm)) && /2 \/ 2명/.test(txt(adm)), '합계·참여 인원·미확인 건수: ' + txt(adm).slice(30, 200));
ok(!/소대장 대위/.test(txt(adm).replace(/소대장 대위 · 관리자/, '')), '관리자 본인은 현황 목록에서 제외');
click(adm, 'button.mhead'); await sleep(500);
ok(/06:00 ~ 06:40/.test(txt(adm)) && adm.document.querySelector('.run img.thumb'), '소속원 펼치면 기록+사진');
click(adm, '.seg button', '검수'); await sleep(500);
ok(/일병 김철수/.test(txt(adm)) && /상병 이영희/.test(txt(adm)) && adm.document.querySelectorAll('.run').length === 2, '검수 탭: 이름과 함께 대기 목록');
click(adm, '.run button', '확인'); await sleep(600);
ok(adm.document.querySelectorAll('.run').length === 1, '확인 처리하면 대기 목록에서 사라짐');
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
await login(k2, 'kim', 'tmp12345'); ok(/기록 추가/.test(txt(k2)), '임시 비밀번호로 로그인');
// 비밀번호 변경(본인)
click(k2, 'button', '비밀번호'); await sleep(50);
const pi = [...k2.document.querySelectorAll('.box input')]; setv(k2, pi[0], 'wrong'); setv(k2, pi[1], 'newpass99'); click(k2, '.box button', '변경'); await sleep(600);
ok(/현재 비밀번호가 맞지/.test(txt(k2)), '현재 비밀번호 틀리면 변경 불가');
setv(k2, pi[0], 'tmp12345'); click(k2, '.box button', '변경'); await sleep(700);
click(k2, 'button', '로그아웃'); await sleep(300);
await login(k2, 'kim', 'newpass99'); ok(/기록 추가/.test(txt(k2)), '비밀번호 변경 후 새 비밀번호 로그인');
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
ok(/로그인/.test(txt(gone)) && !/기록 추가/.test(txt(gone)), '삭제된 사람의 폰은 로그인 화면으로');

console.log(failed ? `\n실패 ${failed}건` : '\n전체 통과');
process.exit(failed ? 1 : 0);
