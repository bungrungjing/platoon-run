(function () {
'use strict';
var root = document.getElementById('root');
var DAYS = ['일', '월', '화', '수', '목', '금', '토'];
var S = { me: null, maxMembers: 40, period: 'month', tab: 'status', open: null, runs: [], busy: false, pend: 0, mq: '', sf: null, saved: {} };

/* ---------- helpers ---------- */
function h(tag, attrs) {
  var e = document.createElement(tag);
  if (attrs) for (var k in attrs) {
    var v = attrs[k]; if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (var i = 2; i < arguments.length; i++) {
    var c = arguments[i]; if (c == null || c === false) continue;
    if (Array.isArray(c)) c.forEach(function (x) { if (x != null && x !== false) e.append(x); }); else e.append(c);
  }
  return e;
}
function put(el) {
  var kids = [];
  (function add(list) { for (var i = 0; i < list.length; i++) { var c = list[i]; if (c == null || c === false) continue; if (Array.isArray(c)) add(c); else kids.push(c); } })([].slice.call(arguments, 1));
  el.replaceChildren.apply(el, kids);
}
function pad(n) { return String(n).padStart(2, '0'); }
function today() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function fmtDate(s) { var p = s.split('-').map(Number); var dt = new Date(p[0], p[1] - 1, p[2]); return p[1] + '월 ' + p[2] + '일 (' + DAYS[dt.getDay()] + ')'; }
function fmtHMS(sec) { var hh = Math.floor(sec / 3600), mm = Math.floor(sec % 3600 / 60), ss = sec % 60; return (hh ? hh + '시간 ' : '') + ((hh || mm) ? mm + '분 ' : '') + ss + '초'; }
function fmtTot(sec) { if (sec < 60) return sec + '초'; var hh = Math.floor(sec / 3600), mm = Math.floor(sec % 3600 / 60); return hh ? hh + '시간 ' + mm + '분' : mm + '분'; }
function fmtKm(km) { return (Math.round(km * 100) / 100) + 'km'; }
function fmtPace(sec, km) { if (!(km > 0)) return ''; var p = Math.round(sec / km); return Math.floor(p / 60) + "'" + pad(p % 60) + '"/km'; }
function toMin(t) { var p = t.split(':').map(Number); return p[0] * 60 + p[1]; }
function durOf(s, e) { return (s && e) ? (toMin(e) - toMin(s) + 1440) % 1440 : 0; }
function flagOf(r) {
  if (r.km > 60) return '⚠ 거리가 매우 길어요 — 사진 확인';
  var p = r.sec / r.km;
  if (p < 150) return '⚠ 페이스가 너무 빨라요(' + fmtPace(r.sec, r.km) + ') — 사진 확인';
  if (p > 1200) return '⚠ 페이스가 매우 느려요(' + fmtPace(r.sec, r.km) + ') — 사진 확인';
  return '';
}
function sumOf(rs) { return rs.reduce(function (a, r) { a.n++; a.sec += r.sec; a.km += r.km; return a; }, { n: 0, sec: 0, km: 0 }); }
function sumLine(rs) { var t = sumOf(rs); return t.n + '회 · ' + fmtTot(t.sec) + ' · ' + fmtKm(t.km); }
function monthStart() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-01'; }

function api(path, opts) {
  return window.Data.call(path, opts).catch(function (e) {
    if (e.status === 401 && S.me && path !== '/api/login') { S.me = null; renderAuth('login', '로그인이 만료됐어요. 다시 로그인하세요.'); }
    throw e;
  });
}
function flash(msg) { var t = h('div', { class: 'toast', role: 'status' }, msg); document.body.append(t); setTimeout(function () { t.remove(); }, 2400); }
function overlay(node) {
  var ov = h('div', { class: 'ov', onclick: function (e) { if (e.target === ov) close(); } }, node);
  function close() { ov.remove(); document.removeEventListener('keydown', key); }
  function key(e) { if (e.key === 'Escape') close(); }
  document.addEventListener('keydown', key); document.body.append(ov); return close;
}
function openPhotos(srcs, idx) {
  var i = idx || 0, img = h('img', { alt: '증빙 사진' }), cnt = h('div', { class: 'vcount' });
  var many = srcs.length > 1;
  var left = h('button', { class: 'vnav l', type: 'button', 'aria-label': '이전 사진', hidden: !many, onclick: function (e) { e.stopPropagation(); go(-1); } }, '‹');
  var right = h('button', { class: 'vnav r', type: 'button', 'aria-label': '다음 사진', hidden: !many, onclick: function (e) { e.stopPropagation(); go(1); } }, '›');
  function draw() { img.src = srcs[i]; cnt.textContent = many ? (i + 1) + ' / ' + srcs.length : ''; }
  function go(d) { i = (i + d + srcs.length) % srcs.length; draw(); }
  var node = h('div', { class: 'viewer' }, img, left, right, cnt);
  function key(e) {
    if (!document.body.contains(node)) { document.removeEventListener('keydown', key); return; }
    if (e.key === 'ArrowLeft' && many) go(-1); else if (e.key === 'ArrowRight' && many) go(1);
  }
  document.addEventListener('keydown', key);
  draw(); overlay(node);
}
function setStatus(el, msg, kind) { el.textContent = msg || ''; el.className = 'status' + (kind ? ' ' + kind : ''); }
function confirmBtn(label, onYes, cls) {
  var big = /\bbig\b/.test(cls || ''), base = big ? 'btn ' : 'btn sm ';
  var b = h('button', { class: base + (cls || 'ghost') }, label), armed = false, t;
  b.addEventListener('click', function () {
    if (!armed) { armed = true; b.textContent = '정말? 한 번 더'; b.className = base + 'danger' + (big ? ' big' : ''); t = setTimeout(function () { armed = false; b.textContent = label; b.className = base + (cls || 'ghost'); }, 3000); return; }
    clearTimeout(t); onYes();
  });
  return b;
}
function modal(title, bodyNodes) {
  var close;
  var box = h('div', { class: 'box' }, h('h2', { style: 'margin:0 0 10px;font-size:16px' }, title), bodyNodes);
  close = overlay(box);
  return close;
}

/* ---------- photo ---------- */
function shrink(file, max, q) {
  return new Promise(function (res, rej) {
    var u = URL.createObjectURL(file), img = new Image();
    img.onload = function () {
      URL.revokeObjectURL(u);
      var w = img.naturalWidth, hh = img.naturalHeight, sc = Math.min(1, max / Math.max(w, hh));
      w = Math.max(1, Math.round(w * sc)); hh = Math.max(1, Math.round(hh * sc));
      var c = document.createElement('canvas'); c.width = w; c.height = hh;
      c.getContext('2d').drawImage(img, 0, 0, w, hh);
      c.toBlob(function (b) { b ? res(b) : rej(new Error('사진 변환에 실패했어요')); }, 'image/jpeg', q);
    };
    img.onerror = function () { URL.revokeObjectURL(u); rej(new Error('이 사진은 읽을 수 없어요. 스크린샷(PNG/JPG)으로 다시 시도하세요.')); };
    img.src = u;
  });
}
function blobToDataURL(b) { return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = function () { rej(new Error('사진 변환에 실패했어요')); }; r.readAsDataURL(b); }); }
async function photoData(file) {
  var w = 1100, q = 0.75, url = '';
  for (var i = 0; i < 4; i++) {
    url = await blobToDataURL(await shrink(file, w, q));
    if (url.length < 600000) return url;
    w = Math.round(w * 0.75); q = Math.max(0.5, q - 0.1);
  }
  throw new Error('사진이 너무 커요');
}

/* ---------- shared UI ---------- */
function topBar() {
  return h('header', { class: 'top' },
    h('div', null, h('div', { class: 'brand' }, '🏃 소대 런닝 기록'), h('div', { class: 'mute sm' }, S.me.name + ' (아이디 ' + S.me.username + ')' + (S.me.role === 'admin' ? ' · 관리자' : ''))),
    h('div', { style: 'display:flex;gap:6px' },
      h('button', { class: 'btn sm ghost', onclick: changePassword }, '비밀번호'),
      h('button', { class: 'btn sm ghost', onclick: logout }, '로그아웃')));
}
function refreshPend() {          // 관리자: 확인 대기 건수를 [검수] 탭에 배지로 표시
  if (!S.me || S.me.role !== 'admin') return;
  api('/api/admin/summary?period=all').then(function (d) {
    S.pend = d.members.reduce(function (a, x) { return a + x.unverified; }, 0);
    if (S.drawTabs) S.drawTabs();
  }).catch(function () {});
}
function logout() { api('/api/logout', { method: 'POST' }).catch(function () {}).then(function () { S.me = null; renderAuth('login'); }); }
function changePassword() {
  var oldp = h('input', { type: 'password', autocomplete: 'current-password' }), newp = h('input', { type: 'password', autocomplete: 'new-password' });
  var st = h('div', { class: 'status' }), close;
  var go = h('button', { class: 'btn block', onclick: function () {
    go.disabled = true;
    api('/api/me/password', { method: 'POST', body: { oldPassword: oldp.value, newPassword: newp.value } })
      .then(function () { close(); flash('비밀번호를 바꿨어요'); })
      .catch(function (e) { setStatus(st, e.message, 'err'); go.disabled = false; });
  } }, '변경');
  close = modal('비밀번호 변경', [h('label', null, '현재 비밀번호', oldp), h('label', null, '새 비밀번호 (6자 이상)', newp), go, st,
    h('button', { class: 'btn ghost block', style: 'margin-top:8px', onclick: function () { close(); } }, '닫기')]);
}
function photoThumbs(r) {
  var box = h('div', { class: 'thumbs' });
  if (!r.photos.length) { box.append(h('span', { class: 'mute sm' }, '사진 정리됨')); return box; }
  var urls = [];
  r.photos.forEach(function (p, i) {
    var img = h('img', { class: 'thumb', loading: 'lazy', alt: '증빙 ' + (i + 1) });
    function gone() { img.replaceWith(h('span', { class: 'mute sm' }, '사진 없음')); }
    box.append(img);
    window.Data.photoUrl(p).then(function (src) {
      urls[i] = src; img.src = src;
      img.addEventListener('click', function () { var list = urls.filter(Boolean); openPhotos(list, list.indexOf(src)); });
    }).catch(gone);
    img.addEventListener('error', gone);
  });
  return box;
}
// opts: admin (확인/삭제 관리자용), name (이름 표시), onChange
function runCard(r, opts) {
  opts = opts || {};
  var flag = opts.admin ? flagOf(r) : '';
  var pace = fmtPace(r.sec, r.km);
  var right = h('div', { class: 'ra' }, photoThumbs(r));
  if (opts.admin) {
    right.append(h('button', { class: 'btn sm' + (r.verified ? '' : ' ghost'), onclick: function () {
      api('/api/admin/runs/' + r.id + '/verify', { method: 'POST', body: { ok: !r.verified } }).then(function () { refreshPend(); if (opts.onChange) opts.onChange(); }).catch(function (e) { flash(e.message); });
    } }, r.verified ? '✔ 확인됨' : '확인'));
    right.append(confirmBtn('삭제', function () { api('/api/admin/runs/' + r.id, { method: 'DELETE' }).then(function () { refreshPend(); if (opts.onChange) opts.onChange(); }).catch(function (e) { flash(e.message); }); }));
  } else if (r.verified) {
    right.append(h('span', { class: 'ok-badge' }, '✔ 확인됨'));
  } else {
    right.append(confirmBtn('삭제', function () { api('/api/runs/' + r.id, { method: 'DELETE' }).then(opts.onChange).catch(function (e) { flash(e.message); }); }));
  }
  var chk = opts.sel ? h('input', { type: 'checkbox', class: 'chk', 'aria-label': '선택', checked: opts.sel.has(r.id), onchange: function (e) { if (e.target.checked) opts.sel.add(r.id); else opts.sel.delete(r.id); if (opts.onSelect) opts.onSelect(); } }) : null;
  return h('div', { class: 'run' + (chk ? ' sel' : ''), 'data-id': r.id, 'data-flag': flag ? '1' : null },
    chk,
    h('div', { class: 'body' },
      opts.name ? h('div', { class: 'rd' }, opts.name) : null,
      h('div', opts.name ? { class: 'mute sm' } : { class: 'rd' }, fmtDate(r.date) + '  ' + r.start + ' ~ ' + r.end),
      h('div', { class: 'rm' }, h('b', null, fmtHMS(r.sec)), ' · ', h('b', null, fmtKm(r.km)), pace ? ' · 페이스 ' + pace : ''),
      flag ? h('div', { class: 'flag' }, flag) : null),
    right);
}

/* ---------- auth ---------- */
function renderAuth(mode, notice) {
  mode = mode || 'login';
  var st = h('div', { class: 'status', role: 'status' });
  var user = h('input', { type: 'text', autocomplete: 'username', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false' });
  var pass = h('input', { type: 'password', autocomplete: mode === 'login' ? 'current-password' : 'new-password' });
  var name = h('input', { type: 'text', maxlength: '20', placeholder: '예: 일병 홍길동' });
  var code = h('input', { type: 'text', autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false' });
  var btn = h('button', { class: 'btn block', type: 'submit' }, mode === 'login' ? '로그인' : '가입하기');
  var form = h('form', { class: 'card', onsubmit: function (e) {
    e.preventDefault(); btn.disabled = true; setStatus(st, mode === 'login' ? '로그인 중…' : '가입 중…');
    var p = mode === 'login'
      ? api('/api/login', { method: 'POST', body: { username: user.value, password: pass.value } })
      : api('/api/register', { method: 'POST', body: { username: user.value, password: pass.value, name: name.value, code: code.value } });
    p.then(function (j) { S.me = j.user; route(); })
      .catch(function (er) { setStatus(st, er.message, 'err'); btn.disabled = false; });
  } },
    h('label', null, '아이디', user),
    h('label', null, '비밀번호' + (mode === 'login' ? '' : ' (6자 이상)'), pass),
    mode === 'login' ? null : h('label', null, '이름 (계급 포함)', name),
    mode === 'login' ? null : h('label', null, '소대 가입 코드', code),
    btn, st);
  var guide = h('div', { class: 'center sm', style: 'margin-top:6px' }, h('a', { href: 'guide.html', target: '_blank', rel: 'noopener' }, '📖 사용 안내 보기'));
  put(root, 
    h('header', { class: 'top' }, h('div', null, h('div', { class: 'brand' }, '🏃 소대 런닝 기록'), h('div', { class: 'mute sm' }, '로그인한 소대원만 이용할 수 있어요'))),
    notice ? h('div', { class: 'notice' }, notice) : null,
    h('div', { class: 'seg' },
      h('button', { class: mode === 'login' ? 'on' : '', onclick: function () { renderAuth('login'); } }, '로그인'),
      h('button', { class: mode === 'register' ? 'on' : '', onclick: function () { renderAuth('register'); } }, '가입')),
    form, guide);
}

/* ---------- member ---------- */
function hm(iso) { return new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)); }
function kstDate(iso) { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso)); }
function clock(sec) { sec = Math.max(0, Math.floor(sec)); return pad(Math.floor(sec / 3600)) + ':' + pad(Math.floor(sec % 3600 / 60)) + ':' + pad(sec % 60); }
// 서버 시각과 폰 시계의 차이(off)를 보정해서 경과 시간을 계산 → 폰 시계를 바꿔도 소용없음
function ticker(el, startIso, off) {
  function go() { if (!document.body.contains(el)) { clearInterval(t); return; } el.textContent = clock((Date.now() + off - new Date(startIso).getTime()) / 1000); }
  var t = setInterval(go, 1000); go();
}
function renderMember() {
  var date = h('input', { type: 'date', value: today(), max: today() });
  var km = h('input', { type: 'number', step: '0.01', min: '0.1', max: '200', inputmode: 'decimal', placeholder: '예: 5.2' });
  var pick = h('input', { type: 'file', accept: 'image/*', multiple: true });
  var files = [], urls = [], pv = h('div', { class: 'pv' }), pcount = h('div', { class: 'mute sm' });
  var st = h('div', { class: 'status', role: 'status' });
  var save = h('button', { class: 'btn block', type: 'button' }, '저장');
  var summary = h('div'), list = h('div'), clockBox = h('div');
  var sess = null, off = 0;
  function drawPrev() {
    urls.forEach(function (u) { URL.revokeObjectURL(u); });
    urls = files.map(function (f) { return URL.createObjectURL(f); });
    put(pv, files.map(function (f, i) {
      return h('div', { class: 'pvi' }, h('img', { src: urls[i], alt: '미리보기 ' + (i + 1) }),
        h('button', { type: 'button', class: 'x', 'aria-label': '이 사진 빼기', onclick: function () { files.splice(i, 1); drawPrev(); } }, '×'));
    }));
    pcount.textContent = files.length + ' / 3장 (한 번에 여러 장 고를 수 있어요)';
  }
  pick.addEventListener('change', function () {
    var added = [].slice.call(pick.files || []), room = 3 - files.length;
    files = files.concat(added.slice(0, Math.max(0, room)));
    if (added.length > room) setStatus(st, '사진은 최대 3장까지예요. 넘는 사진은 뺐어요.', 'err'); else setStatus(st, '');
    try { pick.value = ''; } catch (e) {}
    drawPrev();
  });
  drawPrev();
  function setSess(j) {
    sess = j.session; if (j.serverNow) off = new Date(j.serverNow).getTime() - Date.now();
    if (sess && sess.ended) date.value = kstDate(sess.started);
    drawClock();
  }
  async function act(path, msg) {
    if (S.busy) return; S.busy = true;
    try { setSess(await api(path, { method: 'POST' })); if (msg) flash(msg); } catch (e) { flash(e.message); }
    finally { S.busy = false; }
  }
  var formBox = h('div', null,
    h('label', null, '날짜 (바꿀 수 있어요)', date),
    h('label', null, '거리 (km) — 런닝앱 결과 화면 그대로', km),
    h('label', null, '증빙 사진 (필수, 최대 3장) — 런닝앱 결과 화면 캡처', pick), pv, pcount, save, st);
  function drawClock() {
    if (!sess) {
      put(clockBox, h('div', { class: 'mute sm', style: 'margin-bottom:10px' }, '뛰기 시작할 때 START, 끝나면 STOP 을 누르세요. 시간은 서버가 기록해서 직접 고칠 수 없어요. 앱을 닫아도 계속 흘러가요.'),
        h('button', { class: 'btn block big', type: 'button', onclick: function () { act('/api/session/start', '시작했어요! 💪'); } }, '▶ START'));
    } else if (!sess.ended) {
      var t = h('div', { class: 'clock' });
      put(clockBox, h('div', { class: 'on' }, '● ON — 뛰는 중'), t,
        h('div', { class: 'mute sm center', style: 'margin-bottom:10px' }, hm(sess.started) + ' 시작'),
        h('div', { class: 'bar' },
          confirmBtn('■ STOP (끝내기)', function () { act('/api/session/stop'); }, 'big'),
          confirmBtn('취소 (기록 안 함)', function () { act('/api/session/cancel', '취소했어요'); })));
      ticker(t, sess.started, off);
    } else {
      var secs = Math.round((new Date(sess.ended) - new Date(sess.started)) / 1000);
      put(clockBox, h('div', { class: 'card', style: 'margin-bottom:10px' },
        h('div', { class: 'k' }, '운동 시간 (서버 기록)'), h('div', { class: 'v' }, fmtHMS(secs)),
        h('div', { class: 'mute sm' }, hm(sess.started) + ' ~ ' + hm(sess.ended))),
        h('div', { class: 'mute sm', style: 'margin-bottom:8px' }, '아래에 런닝앱 거리와 캡처를 넣고 저장하면 끝이에요.'),
        h('div', { class: 'bar' }, confirmBtn('이 기록 버리기', function () { act('/api/session/cancel', '버렸어요'); })));
    }
    formBox.hidden = !(sess && sess.ended);
  }
  save.addEventListener('click', async function () {
    if (S.busy) return;
    if (!sess || !sess.ended) return setStatus(st, '먼저 START 와 STOP 을 눌러 시간을 기록하세요.', 'err');
    if (!date.value) return setStatus(st, '날짜를 확인하세요.', 'err');
    var k = parseFloat(String(km.value).replace(',', '.'));
    if (!(k >= 0.1)) return setStatus(st, '런닝앱에 나온 거리를 km로 입력하세요. (예: 5.2)', 'err');
    if (!files.length) return setStatus(st, '런닝앱 결과 화면 캡처를 첨부하세요. (최대 3장)', 'err');
    S.busy = true; save.disabled = true; setStatus(st, '사진 올리는 중…');
    try {
      var shots = [];
      for (var i = 0; i < files.length; i++) shots.push(await photoData(files[i]));
      await api('/api/runs', { method: 'POST', body: { date: date.value, km: k, photos: shots } });
      km.value = ''; files = []; drawPrev(); sess = null; drawClock();
      setStatus(st, ''); flash('저장했어요 ✔'); await load();
    } catch (e) { setStatus(st, e.message, 'err'); }
    finally { S.busy = false; save.disabled = false; }
  });
  async function load() {
    try { S.runs = (await api('/api/runs')).runs; } catch (e) { return; }
    var ms = monthStart();
    put(summary, h('div', { class: 'card' }, h('div', { class: 'sum' },
      h('div', null, h('div', { class: 'k' }, '이번 달'), h('div', { class: 'v' }, sumLine(S.runs.filter(function (r) { return r.date >= ms; })))),
      h('div', null, h('div', { class: 'k' }, '전체'), h('div', { class: 'v' }, sumLine(S.runs))))));
    put(list, S.runs.length ? S.runs.map(function (r) { return runCard(r, { onChange: load }); }) : h('div', { class: 'empty' }, '아직 기록이 없어요. 위에서 START 를 눌러 시작해 보세요.'));
  }
  put(root, topBar(), h('div', { class: 'mgrid' },
    h('div', { class: 'card formcard' }, h('h2', null, '런닝 기록'), clockBox, formBox),
    h('div', { class: 'mright' }, summary, list)),
    h('div', { class: 'center sm', style: 'margin-top:14px' }, h('a', { href: 'guide.html', target: '_blank', rel: 'noopener' }, '📖 사용 안내')));
  drawClock();
  api('/api/session').then(setSess).catch(function () {});
  load();
}

/* ---------- admin ---------- */
function renderAdmin() {
  var body = h('div');
  var tabs = h('div', { class: 'seg' });
  function drawTabs() {
    put(tabs, [['status', '현황'], ['pending', '검수'], ['search', '검색'], ['archive', '보관'], ['settings', '설정']].map(function (t) {
      return h('button', { class: S.tab === t[0] ? 'on' : '', onclick: function () { S.tab = t[0]; S.open = null; drawTabs(); show(); } }, t[1], t[0] === 'pending' && S.pend ? h('span', { class: 'pbadge', 'aria-label': '확인 대기 ' + S.pend + '건' }, S.pend) : null);
    }));
  }
  function show() { put(body, h('div', { class: 'empty' }, '불러오는 중…')); ({ status: tabStatus, pending: tabPending, search: tabSearch, archive: tabArchive, settings: tabSettings })[S.tab](body).catch(function (e) { put(body, h('div', { class: 'notice' }, e.message)); }); }
  put(root, topBar(), tabs, body);
  S.drawTabs = drawTabs; drawTabs(); show(); refreshPend();
  if (!S.autoDone) {            // 관리자가 앱을 열면 지난 분기(또는 지난 달) 사진을 조용히 자동 정리
    S.autoDone = true;
    api('/api/admin/autopurge', { method: 'POST' }).then(function (r) { if (r.photos) flash('지난 기간 사진 ' + r.photos + '장을 자동으로 정리했어요'); }).catch(function () {});
  }
}
async function tabStatus(box) {
  var data = await api('/api/admin/summary?period=' + S.period);
  var m = data.members;
  var allKm = {};
  (S.period === 'all' ? data : await api('/api/admin/summary?period=all')).members.forEach(function (x) { allKm[x.id] = x.km; });
  var tot = m.reduce(function (a, x) { a.n += x.n; a.sec += x.sec; a.km += x.km; a.unv += x.unverified; return a; }, { n: 0, sec: 0, km: 0, unv: 0 });
  var active = m.filter(function (x) { return x.n > 0; }).length;
  var label = { week: '이번 주', month: '이번 달', all: '전체' }[S.period];
  var seg = h('div', { class: 'seg' }, [['week', '이번 주'], ['month', '이번 달'], ['all', '전체']].map(function (p) {
    return h('button', { class: S.period === p[0] ? 'on' : '', onclick: function () { S.period = p[0]; S.open = null; tabStatus(box); } }, p[1]);
  }));
  var onBox = h('div', { class: 'card oncard' });
  function paintOn(act) {
    var aoff = act.serverNow ? new Date(act.serverNow).getTime() - Date.now() : 0;
    put(onBox, h('div', { class: 'k' }, '🟢 지금 뛰는 중 (' + act.active.length + '명)'),
      act.active.length ? act.active.map(function (x) {
        var t = h('span', { class: 'clk' });
        var row = h('div', { class: 'onrow' }, h('b', null, x.name), ' ', t, ' ', h('span', { class: 'mute sm' }, hm(x.started) + ' 시작'),
          confirmBtn('해제', function () { api('/api/admin/active/' + x.id + '/cancel', { method: 'POST' }).then(function () { return api('/api/admin/active'); }).then(paintOn).catch(function (e) { flash(e.message); }); }));
        setTimeout(function () { ticker(t, x.started, aoff); }, 0); return row;
      }) : h('div', { class: 'mute sm' }, '지금 뛰는 사람이 없어요.'));
  }
  paintOn(await api('/api/admin/active'));
  if (S.onPoll) clearInterval(S.onPoll);
  S.onPoll = setInterval(function () {      // 20초마다 ON 명단만 새로 불러옴
    if (!document.body.contains(onBox)) { clearInterval(S.onPoll); S.onPoll = null; return; }
    api('/api/admin/active').then(paintOn).catch(function () {});
  }, 20000);
  var out = [onBox, seg,
    h('div', { class: 'card' }, h('div', { class: 'sum' },
      h('div', null, h('div', { class: 'k' }, label + ' 참여'), h('div', { class: 'v' }, active + ' / ' + m.length + '명 (정원 ' + data.maxMembers + ')')),
      h('div', null, h('div', { class: 'k' }, '합계'), h('div', { class: 'v' }, tot.n + '회 · ' + fmtTot(tot.sec) + ' · ' + fmtKm(tot.km)))),
      h('div', { class: 'sm mute', style: 'margin-top:8px' }, '확인 대기 ' + tot.unv + '건')),
    h('div', { class: 'bar' },
      h('button', { class: 'btn sm ghost', onclick: function () { window.Data.exportCsv(S.period).catch(function (e) { flash(e.message); }); } }, '📋 ' + label + ' 엑셀(CSV) 받기'),
      h('button', { class: 'btn sm ghost', onclick: function () { window.Data.exportTotals().then(function (n) { flash('소대원 ' + n + '명 누적 CSV를 받았어요'); }).catch(function (e) { flash(e.message); }); } }, '🏅 소대원별 누적 CSV'),
      h('button', { class: 'btn sm ghost', onclick: function () { window.Data.exportJson().catch(function (e) { flash(e.message); }); } }, '💾 전체 백업(JSON)'))];
  var nameIn = h('input', { type: 'text', value: S.mq, placeholder: '🔎 이름·아이디로 찾기', autocapitalize: 'none', 'aria-label': '소속원 찾기' });
  var none = h('div', { class: 'empty', hidden: true }, '찾는 소속원이 없어요.');
  function applyFilter() {
    S.mq = nameIn.value.trim().toLowerCase(); var any = false;
    [].forEach.call(box.querySelectorAll('.mem'), function (el) { var hit = !S.mq || el.getAttribute('data-k').indexOf(S.mq) >= 0; el.hidden = !hit; if (hit) any = true; });
    none.hidden = any || !m.length;
  }
  nameIn.addEventListener('input', applyFilter);
  out.push(h('div', { class: 'searchbox' }, nameIn), none);
  if (!m.length) out.push(h('div', { class: 'empty' }, '아직 가입한 소속원이 없어요. 설정 탭에서 가입 코드를 확인해 알려 주세요.'));
  var memList = h('div', { class: 'memlist' }); out.push(memList);
  m.forEach(function (x) {
    var isOpen = S.open === x.id, item = h('div', { class: 'mem', 'data-k': (x.name + ' ' + x.username).toLowerCase() });
    memList.append(item);
    item.append(h('button', { class: 'mhead', onclick: function () { S.open = isOpen ? null : x.id; tabStatus(box); } },
      h('span', { class: 'n' }, (isOpen ? '▾ ' : '▸ ') + x.name),
      h('span', { class: 's' }, x.n + '회 · ' + fmtTot(x.sec) + ' · ' + fmtKm(x.km), S.period === 'all' ? null : h('div', { class: 'tot' }, '누적 ' + fmtKm(allKm[x.id] || 0)), x.last ? h('div', null, '최근 ' + fmtDate(x.last)) : null, x.unverified ? h('div', { class: 'flag' }, '미확인 ' + x.unverified + '건') : null)));
    if (isOpen) {
      var wrap = h('div', { class: 'mbody' }, h('div', { class: 'empty' }, '불러오는 중…'));
      item.append(wrap);
      api('/api/admin/runs?user=' + x.id + '&period=' + S.period).then(function (j) {
        put(wrap, j.runs.length ? j.runs.map(function (r) { return runCard(r, { admin: true, onChange: function () { tabStatus(box); } }); }) : h('div', { class: 'empty' }, '이 기간에 기록이 없어요.'));
      }).catch(function (e) { put(wrap, h('div', { class: 'notice' }, e.message)); });
    }
  });
  put(box, out);
  if (S.mq) applyFilter();
}
async function tabPending(box) {
  var j = await api('/api/admin/pending');
  if (!j.runs.length) { put(box, h('div', { class: 'empty' }, '확인 대기 중인 기록이 없어요 👍')); return; }
  var sel = new Set(), armed = false, tm;
  var info = h('span', { class: 'mute sm' });
  var go = h('button', { class: 'btn sm', type: 'button' });
  function boxes() { return [].slice.call(box.querySelectorAll('input.chk')); }
  function upd() {
    var n = sel.size; info.textContent = n ? n + '건 선택됨' : '';
    armed = false; clearTimeout(tm); go.disabled = !n; go.className = 'btn sm'; go.textContent = '✔ 선택한 ' + n + '건 확인';
  }
  function setAll(on, onlyNormal) {
    j.runs.forEach(function (r) { if (on && (!onlyNormal || !flagOf(r))) sel.add(r.id); else if (!on) sel.delete(r.id); });
    boxes().forEach(function (c) { c.checked = sel.has(Number(c.closest('.run').getAttribute('data-id'))); }); upd();
  }
  go.addEventListener('click', function () {
    if (!sel.size) return;
    if (!armed) { armed = true; go.className = 'btn sm danger'; go.textContent = '사진 다 보셨나요? ' + sel.size + '건 확인 — 한 번 더'; tm = setTimeout(upd, 4000); return; }
    clearTimeout(tm); go.disabled = true;
    api('/api/admin/runs/verify-bulk', { method: 'POST', body: { ids: Array.from(sel) } })
      .then(function (r) { flash(r.n + '건을 확인했어요'); refreshPend(); tabPending(box); })
      .catch(function (e) { flash(e.message); upd(); });
  });
  var nFlag = j.runs.filter(flagOf).length;
  put(box, h('div', { class: 'notice' }, '사진(런닝앱 화면)을 눌러 크게 보고, 입력한 거리·시간과 맞으면 [확인]을 누르세요. 여러 건은 체크해서 한꺼번에 확인할 수 있어요. ' + (j.runs.length >= 200 ? '(최근 200건)' : '')),
    h('div', { class: 'bar pbar' },
      h('button', { class: 'btn sm ghost', type: 'button', onclick: function () { setAll(true, true); } }, '정상 기록 전체 선택' + (nFlag ? ' (⚠ ' + nFlag + '건 제외)' : '')),
      h('button', { class: 'btn sm ghost', type: 'button', onclick: function () { setAll(false); } }, '선택 해제'), go, info),
    j.runs.map(function (r) { return runCard(r, { admin: true, name: r.name, sel: sel, onSelect: upd, onChange: function () { tabPending(box); } }); }));
  upd();
}
async function tabSearch(box) {
  var F = S.sf || (S.sf = { q: '', from: '', to: '', status: '', minKm: '' });
  var q = h('input', { type: 'text', value: F.q, placeholder: '이름 또는 아이디', autocapitalize: 'none' });
  var from = h('input', { type: 'date', value: F.from }), to = h('input', { type: 'date', value: F.to });
  var status = h('select', { 'aria-label': '확인 상태' }, [['', '전체'], ['pending', '확인 대기'], ['verified', '확인됨']].map(function (o) { return h('option', { value: o[0], selected: F.status === o[0] }, o[1]); }));
  var minKm = h('input', { type: 'number', step: '0.1', min: '0', inputmode: 'decimal', value: F.minKm, placeholder: '예: 5' });
  var list = h('div', { class: 'list' }), info = h('div', { class: 'mute sm', style: 'margin:4px 0 10px' });
  var moreBtn = h('button', { class: 'btn ghost block', type: 'button', hidden: true }, '더 보기');
  var shown = [], offset = 0, seq = 0;
  function read() { F.q = q.value; F.from = from.value; F.to = to.value; F.status = status.value; F.minKm = minKm.value; return F; }
  function qs(off) { var u = new URLSearchParams(); ['q', 'from', 'to', 'status', 'minKm'].forEach(function (k) { u.set(k, F[k]); }); u.set('offset', off); return u.toString(); }
  async function run(reset) {
    read();
    if (F.from && F.to && F.from > F.to) { put(list, h('div', { class: 'notice' }, '시작일이 종료일보다 늦어요.')); return; }
    var my = ++seq;
    if (reset) { shown = []; offset = 0; put(list, h('div', { class: 'empty' }, '검색 중…')); }
    var j;
    try { j = await api('/api/admin/search?' + qs(offset)); } catch (e) { put(list, h('div', { class: 'notice' }, e.message)); return; }
    if (my !== seq) return;
    shown = shown.concat(j.runs); offset += j.runs.length;
    put(list, shown.length ? shown.map(function (r) { return runCard(r, { admin: true, name: r.name, onChange: function () { run(true); } }); }) : h('div', { class: 'empty' }, '조건에 맞는 기록이 없어요.'));
    var t = sumOf(shown);
    info.textContent = shown.length ? '불러온 기록 ' + t.n + '건 · ' + fmtTot(t.sec) + ' · ' + fmtKm(t.km) + (j.hasMore ? ' (더 있어요)' : '') : '';
    moreBtn.hidden = !j.hasMore;
  }
  moreBtn.addEventListener('click', function () { run(false); });
  var form = h('form', { class: 'card', onsubmit: function (e) { e.preventDefault(); run(true); } },
    h('h2', null, '기록 검색'),
    h('label', null, '이름 · 아이디', q),
    h('div', { class: 'row2' }, h('label', null, '시작일', from), h('label', null, '종료일', to)),
    h('div', { class: 'row2' }, h('label', null, '확인 상태', status), h('label', null, '최소 거리 (km)', minKm)),
    h('div', { class: 'bar' },
      h('button', { class: 'btn sm', type: 'submit' }, '🔎 검색'),
      h('button', { class: 'btn sm ghost', type: 'button', onclick: function () { S.sf = null; tabSearch(box); } }, '조건 지우기'),
      h('button', { class: 'btn sm ghost', type: 'button', onclick: function () {
        window.Data.exportSearch(read()).then(function (n) { flash('검색 결과 ' + n + '건을 CSV로 받았어요'); }).catch(function (e) { flash(e.message); });
      } }, '📋 이 조건 CSV 받기')));
  put(box, form, info, list, moreBtn);
  run(true);
}
function qLabel(s) { var m = +s.slice(5, 7); return s.slice(0, 4) + '년 ' + ((m - 1) / 3 + 1) + '분기 (' + m + '~' + (m + 2) + '월)'; }
async function tabArchive(box) {
  var j = await api('/api/admin/archive'), cyc = (await api('/api/admin/settings')).photoCycle, qs = j.quarters.slice().reverse();
  function purge(x, mode) {
    return function () {
      flash('정리 중… 잠시만 기다려 주세요');
      api('/api/admin/archive/purge', { method: 'POST', body: { from: x.start, to: x.end, mode: mode } })
        .then(function (r) { flash(r.runs + '건 정리 · 사진 ' + r.photos + '장 삭제'); tabArchive(box); })
        .catch(function (e) { flash(e.message); tabArchive(box); });
    };
  }
  var rows = qs.map(function (x) {
    var saved = !!S.saved[x.start], can = x.closed && saved;
    return h('div', { class: 'card qcard' },
      h('div', { style: 'display:flex;justify-content:space-between;gap:8px;align-items:baseline' },
        h('b', null, qLabel(x.start)), h('span', { class: 'sm ' + (x.closed ? 'mute' : 'ok-badge') }, x.closed ? '지난 분기' : '진행 중')),
      h('div', { class: 'mute sm', style: 'margin:4px 0 10px' }, '기록 ' + x.runs + '건 · 사진 ' + x.photos + '장'),
      h('div', { class: 'bar' },
        h('button', { class: 'btn sm' + (saved ? ' ghost' : ''), type: 'button', onclick: function () {
          window.Data.exportRange(x.start, x.end).then(function (n) { S.saved[x.start] = true; flash(n + '건 CSV를 받았어요'); tabArchive(box); }).catch(function (e) { flash(e.message); });
        } }, saved ? '✔ CSV 받음 (다시 받기)' : '📋 1. CSV 받기'),
        can ? confirmBtn('2. 사진만 삭제', purge(x, 'photos')) : h('button', { class: 'btn sm ghost', type: 'button', disabled: true }, '2. 사진만 삭제'),
        can ? confirmBtn('2. 기록+사진 삭제', purge(x, 'all'), 'ghost') : h('button', { class: 'btn sm ghost', type: 'button', disabled: true }, '2. 기록+사진 삭제')),
      !x.closed ? h('div', { class: 'sm mute' }, '분기가 끝난 뒤에 삭제할 수 있어요.') : !saved ? h('div', { class: 'sm mute' }, '먼저 CSV를 받아야 삭제 버튼이 켜져요.') : null);
  });
  put(box,
    h('div', { class: 'notice' }, cyc === 'off' ? '사진 자동 정리: 꺼짐 (설정 탭에서 켤 수 있어요)' : '사진 자동 정리: 켜짐 — ' + (cyc === 'month' ? '매달' : '분기마다') + ' 끝난 기간의 사진을 관리자가 앱을 열 때 자동으로 지워요. (확인 처리된 기록의 사진만, 기록·거리는 남아요)'),
    h('div', { class: 'notice' }, '직접 하려면 — 3개월(분기)마다: ① CSV를 받아 보관 → ② 사진만 삭제(기록·누적 거리는 남음) 또는 기록까지 삭제. 삭제하면 되돌릴 수 없어요.'),
    h('div', { class: 'bar' }, h('button', { class: 'btn sm ghost', onclick: function () { window.Data.exportJson().catch(function (e) { flash(e.message); }); } }, '💾 전체 백업(JSON)')),
    rows.length ? h('div', { class: 'qgrid' }, rows) : h('div', { class: 'empty' }, '아직 기록이 없어요.'));
}
async function tabSettings(box) {
  var s = await api('/api/admin/settings'), u = await api('/api/admin/users');
  var codeIn = h('input', { type: 'text', value: s.joinCode, maxlength: '20', autocapitalize: 'characters' });
  var st = h('div', { class: 'status' });
  var codeCard = h('div', { class: 'card' },
    h('h2', null, '소대 가입 코드'),
    h('div', { class: 'mute sm', style: 'margin-bottom:8px' }, '이 코드를 아는 사람만 가입할 수 있어요. 소대원에게만 알려 주세요.'),
    h('label', null, '코드 (영문·숫자·한글 4~20자)', codeIn),
    h('div', { class: 'bar' },
      h('button', { class: 'btn sm', onclick: function () { api('/api/admin/settings', { method: 'POST', body: { joinCode: codeIn.value } }).then(function () { setStatus(st, '코드를 바꿨어요', 'ok'); }).catch(function (e) { setStatus(st, e.message, 'err'); }); } }, '코드 변경'),
      h('button', { class: 'btn sm ghost', onclick: function () { api('/api/admin/settings', { method: 'POST', body: { regOpen: !s.regOpen } }).then(function () { tabSettings(box); }).catch(function (e) { setStatus(st, e.message, 'err'); }); } }, s.regOpen ? '가입 닫기' : '가입 열기')),
    h('div', { class: 'sm' }, '가입 상태: ' + (s.regOpen ? '열려 있음' : '닫힘')), st);
  var cycSel = h('select', { 'aria-label': '사진 자동 정리 주기' }, [['quarter', '3개월(분기)마다 — 기본'], ['month', '매달 (사진이 많이 쌓일 때)'], ['off', '자동 정리 안 함']].map(function (o) { return h('option', { value: o[0], selected: s.photoCycle === o[0] }, o[1]); }));
  var cycCard = h('div', { class: 'card' }, h('h2', null, '사진 자동 정리'),
    h('div', { class: 'mute sm', style: 'margin-bottom:8px' }, '끝난 기간의 사진을 관리자가 앱을 열 때 자동으로 지워요. 확인 처리된 기록의 사진만 지우고, 기록(날짜·시간·거리)과 누적 순위는 그대로 남아요. 매일 3장씩 올리면 매달로 바꾸세요.'),
    h('label', null, '정리 주기', cycSel),
    h('button', { class: 'btn sm', onclick: function () { api('/api/admin/settings', { method: 'POST', body: { photoCycle: cycSel.value } }).then(function () { flash('저장했어요'); }).catch(function (e) { flash(e.message); }); } }, '저장'));
  var users = h('div', { class: 'card' }, h('h2', null, '소속원 ' + u.users.length + ' / ' + u.maxMembers + '명'),
    u.users.length ? u.users.map(function (x) {
      return h('div', { class: 'urow' },
        h('div', null, h('div', { style: 'font-weight:700' }, x.name), h('div', { class: 'mute sm' }, '@' + x.username)),
        h('div', { style: 'display:flex;gap:6px' },
          h('button', { class: 'btn sm ghost', onclick: function () { resetPw(x); } }, '비번 초기화'),
          confirmBtn('삭제', function () { api('/api/admin/users/' + x.id, { method: 'DELETE' }).then(function () { tabSettings(box); }).catch(function (e) { flash(e.message); }); })));
    }) : h('div', { class: 'empty' }, '가입한 소속원이 없어요.'));
  put(box, codeCard, cycCard, users, h('div', { class: 'sm mute' }, '소속원을 삭제하면 그 사람의 기록과 사진도 모두 지워져요.'));
}
function resetPw(x) {
  var p = h('input', { type: 'text', autocomplete: 'off', placeholder: '새 임시 비밀번호 (6자 이상)' }), st = h('div', { class: 'status' }), close;
  var go = h('button', { class: 'btn block', onclick: function () {
    go.disabled = true;
    api('/api/admin/users/' + x.id + '/password', { method: 'POST', body: { password: p.value } })
      .then(function () { close(); flash('초기화했어요. 본인에게 알려 주세요.'); })
      .catch(function (e) { setStatus(st, e.message, 'err'); go.disabled = false; });
  } }, '초기화');
  close = modal(x.name + ' 비밀번호 초기화', [h('label', null, '임시 비밀번호', p), go, st,
    h('button', { class: 'btn ghost block', style: 'margin-top:8px', onclick: function () { close(); } }, '닫기')]);
}

/* ---------- boot ---------- */
function route() { if (!S.me) renderAuth('login'); else if (S.me.role === 'admin') { S.tab = 'status'; renderAdmin(); } else renderMember(); }
api('/api/me').then(function (j) { S.me = j.user; S.maxMembers = j.maxMembers; route(); }).catch(function () { S.me = null; renderAuth('login'); });
})();
