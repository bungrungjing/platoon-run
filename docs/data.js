/* Supabase 데이터 계층: 화면(app.js)이 부르는 /api/... 주소를 Supabase 호출로 바꿔 줍니다. */
(function () {
'use strict';
var cfg = window.APP_CONFIG || {};
var sb = window.supabase.createClient(cfg.url, cfg.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
var BUCKET = 'photos';

function fail(msg, status) { var e = new Error(msg); e.status = status || 400; return e; }
function mapErr(er, status) {
  var m = String((er && er.message) || er || ''), c = er && er.code;
  status = status || (er && er.status) || 400;
  if (status === 401 || c === 'PGRST301' || /JWT expired/i.test(m)) return fail('로그인이 만료됐어요. 다시 로그인하세요.', 401);
  if (c === '23505') return fail('같은 날짜·시간의 기록이 이미 있어요.', 409);
  if (c === '23514') return fail('입력값을 다시 확인하세요. (거리 0.1~200km)', 400);
  if (c === '42501' || /row-level security|permission denied/i.test(m)) return fail('권한이 없어요.', 403);
  if (/forbidden/.test(m)) return fail('관리자만 할 수 있어요.', 403);
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return fail('인터넷 연결을 확인하세요.', 0);
  return fail(m || '요청에 실패했어요', status);
}
function ck(res) { if (res.error) throw mapErr(res.error, res.status); return res.data; }

function pad(n) { return String(n).padStart(2, '0'); }
function kstToday() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
function periodStart(p) {
  var t = kstToday();
  if (p === 'month') return t.slice(0, 8) + '01';
  if (p === 'week') { var d = new Date(t + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); }
  return '0001-01-01';
}
function normPeriod(p) { return p === 'week' || p === 'all' ? p : 'month'; }
function mapRun(r) {
  return { id: r.id, date: r.date, start: r.start_time, end: r.end_time, sec: r.sec, km: Number(r.km), verified: r.verified, photo: r.photo_path, name: r.profiles ? r.profiles.name : undefined };
}
function emailOf(u) { return String(u).trim().toLowerCase() + '@' + (cfg.emailDomain || 'platoon-run.app'); }
function checkPw(p) { if (typeof p !== 'string' || p.length < 6) throw fail('비밀번호는 6자 이상이에요.'); if (p.length > 72) throw fail('비밀번호가 너무 길어요.'); }

async function myProfile() {
  var s = (await sb.auth.getSession()).data.session;
  if (!s) throw fail('로그인이 필요해요.', 401);
  var r = await sb.from('profiles').select('id,username,name,role').eq('id', s.user.id).maybeSingle();
  if (r.error) throw mapErr(r.error, r.status);
  if (!r.data) { await sb.auth.signOut(); throw fail('계정이 없어요. 다시 로그인하세요.', 401); }
  return r.data;
}

/* ---- 사진 ---- */
var urlCache = {};
function photoUrl(path) {
  if (!path) return Promise.reject(fail('사진 없음'));
  var c = urlCache[path];
  if (c && c.t > Date.now()) return Promise.resolve(c.url);
  return sb.storage.from(BUCKET).createSignedUrl(path, 3600).then(function (r) {
    if (r.error || !r.data) throw fail('사진을 불러오지 못했어요');
    urlCache[path] = { url: r.data.signedUrl, t: Date.now() + 3000 * 1000 };
    return r.data.signedUrl;
  });
}
function removePhotos(paths) {
  paths = paths.filter(Boolean);
  if (!paths.length) return Promise.resolve();
  return sb.storage.from(BUCKET).remove(paths).then(function () {}, function () {});
}
async function dataUrlToBlob(u) { return (await fetch(u)).blob(); }

/* ---- 내보내기 ---- */
function csvCell(v) { var s = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function clock(sec) { return [Math.floor(sec / 3600), Math.floor(sec % 3600 / 60), sec % 60].map(pad).join(':'); }
function download(name, text, type) {
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + text], { type: type + ';charset=utf-8' }));
  a.download = name; document.body.append(a); a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
async function allRuns(since) {
  var out = [], from = 0, step = 1000;
  for (;;) {
    var r = await sb.from('runs').select('*, profiles(name,username)').gte('date', since).order('date').order('start_time').range(from, from + step - 1);
    var rows = ck(r); out = out.concat(rows);
    if (rows.length < step) return out;
    from += step;
  }
}
async function exportCsv(period) {
  period = normPeriod(period);
  var rows = await allRuns(periodStart(period));
  rows.sort(function (a, b) { return (a.profiles.name + a.date + a.start_time).localeCompare(b.profiles.name + b.date + b.start_time, 'ko'); });
  var lines = [['이름', '아이디', '날짜', '시작', '종료', '시간', '거리(km)', '확인'].join(',')];
  rows.forEach(function (r) { lines.push([r.profiles.name, r.profiles.username, r.date, r.start_time, r.end_time, clock(r.sec), Number(r.km), r.verified ? '확인' : ''].map(csvCell).join(',')); });
  download('run-' + period + '-' + kstToday() + '.csv', lines.join('\r\n'), 'text/csv');
}
async function exportJson() {
  var rows = await allRuns('0001-01-01');
  var users = ck(await sb.from('profiles').select('id,username,name,role,created_at'));
  download('run-backup-' + kstToday() + '.json', JSON.stringify({ exportedAt: new Date().toISOString(), users: users, runs: rows }, null, 1), 'application/json');
}

/* ---- 라우터 ---- */
var routes = [];
function route(method, re, fn) { routes.push({ method: method, re: re, fn: fn }); }

route('GET', /^\/api\/me$/, async function () {
  var me = await myProfile(), max = 40;
  if (me.role === 'admin') { var s = await sb.from('settings').select('max_members').maybeSingle(); if (s.data) max = s.data.max_members; }
  return { user: me, maxMembers: max };
});
route('POST', /^\/api\/login$/, async function (m, q, b) {
  var u = String(b.username || '').trim().toLowerCase();
  if (!u || !b.password) throw fail('아이디와 비밀번호를 입력하세요.');
  var r = await sb.auth.signInWithPassword({ email: emailOf(u), password: String(b.password) });
  if (r.error) {
    if (/Invalid login credentials/i.test(r.error.message)) throw fail('아이디 또는 비밀번호가 맞지 않아요.', 401);
    if (r.error.status === 429) throw fail('시도가 너무 많아요. 잠시 후 다시 해 주세요.', 429);
    throw mapErr(r.error, r.status);
  }
  return { user: await myProfile() };
});
route('POST', /^\/api\/register$/, async function (m, q, b) {
  var u = String(b.username || '').trim().toLowerCase(), name = String(b.name || '').trim(), code = String(b.code || '').trim();
  if (!/^[a-z0-9_]{3,20}$/.test(u)) throw fail('아이디는 영문 소문자·숫자·밑줄(_) 3~20자예요.');
  checkPw(b.password);
  if (!name || name.length > 20) throw fail('이름(계급 포함)을 20자 이내로 입력하세요.');
  if (!code) throw fail('소대 가입 코드를 입력하세요.');
  var st = await sb.rpc('join_open');
  if (!st.error) {
    if (st.data === 'closed') throw fail('지금은 가입이 닫혀 있어요. 소대장님께 문의하세요.');
    if (st.data === 'full') throw fail('정원이 다 찼어요. 소대장님께 문의하세요.');
  }
  var r = await sb.auth.signUp({ email: emailOf(u), password: String(b.password), options: { data: { username: u, name: name, code: code } } });
  if (r.error) {
    var msg = r.error.message || '';
    if (/already registered|already been registered/i.test(msg)) throw fail('이미 쓰고 있는 아이디예요.', 409);
    if (r.error.status === 429 || /rate limit/i.test(msg)) throw fail('시도가 너무 많아요. 잠시 후 다시 해 주세요.', 429);
    if (/Password should be/i.test(msg)) throw fail('비밀번호는 6자 이상이에요.');
    if (/Database error|unexpected_failure/i.test(msg) || r.error.status === 500) throw fail('가입 코드가 맞는지 확인하세요. (아이디·이름이 겹쳐도 이렇게 나올 수 있어요)', 400);
    throw mapErr(r.error, r.status);
  }
  if (!r.data.session) { await sb.auth.signOut(); throw fail('서버 설정 오류: Supabase에서 "Confirm email"을 꺼야 해요. 소대장님께 알려 주세요.', 500); }
  return { user: await myProfile() };
});
route('POST', /^\/api\/logout$/, async function () { await sb.auth.signOut(); return { ok: true }; });
route('POST', /^\/api\/me\/password$/, async function (m, q, b) {
  checkPw(b.newPassword);
  var cur = (await sb.auth.getUser()).data.user;
  if (!cur) throw fail('로그인이 필요해요.', 401);
  var re = await sb.auth.signInWithPassword({ email: cur.email, password: String(b.oldPassword || '') });
  if (re.error) throw fail('현재 비밀번호가 맞지 않아요.', 400);
  var up = await sb.auth.updateUser({ password: String(b.newPassword) });
  if (up.error) throw mapErr(up.error, up.status);
  return { ok: true };
});

route('GET', /^\/api\/runs$/, async function () {
  var rows = ck(await sb.from('runs').select('*').order('date', { ascending: false }).order('start_time', { ascending: false }).limit(500));
  return { runs: rows.map(mapRun) };
});
route('POST', /^\/api\/runs$/, async function (m, q, b) {
  var uid = (await sb.auth.getSession()).data.session;
  if (!uid) throw fail('로그인이 필요해요.', 401);
  uid = uid.user.id;
  var km = Math.round(Number(b.km) * 100) / 100;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) throw fail('날짜를 확인하세요.');
  if (!/^\d{2}:\d{2}$/.test(b.start || '') || !/^\d{2}:\d{2}$/.test(b.end || '')) throw fail('시작/종료 시각을 확인하세요.');
  if (!(km >= 0.1 && km <= 200)) throw fail('거리는 0.1~200km 사이로 입력하세요.');
  if (typeof b.photo !== 'string' || b.photo.indexOf('data:image/jpeg') !== 0) throw fail('증빙 사진이 필요해요.');
  var blob = await dataUrlToBlob(b.photo);
  var path = uid + '/' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.jpg';
  var up = await sb.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false });
  if (up.error) throw fail('사진을 올리지 못했어요: ' + up.error.message, up.error.statusCode || 400);
  var ins = await sb.from('runs').insert({ date: b.date, start_time: b.start, end_time: b.end, km: km, photo_path: path }).select().single();
  if (ins.error) { await removePhotos([path]); throw mapErr(ins.error, ins.status); }
  return { run: mapRun(ins.data) };
});
route('DELETE', /^\/api\/runs\/(\d+)$/, async function (m) {
  var r = ck(await sb.from('runs').delete().eq('id', m[1]).select('photo_path'));
  if (!r.length) throw fail('확인된 기록은 삭제할 수 없어요.', 403);
  await removePhotos(r.map(function (x) { return x.photo_path; }));
  return { ok: true };
});

/* ---- 관리자 ---- */
route('GET', /^\/api\/admin\/summary$/, async function (m, q) {
  var period = normPeriod(q.get('period'));
  var rows = ck(await sb.rpc('admin_summary', { p_since: periodStart(period) }));
  var s = ck(await sb.from('settings').select('max_members').single());
  return { period: period, maxMembers: s.max_members, members: rows.map(function (x) { return { id: x.id, name: x.name, username: x.username, n: Number(x.n), sec: Number(x.sec), km: Number(x.km), last: x.last_date, unverified: Number(x.unverified) }; }) };
});
route('GET', /^\/api\/admin\/runs$/, async function (m, q) {
  var rows = ck(await sb.from('runs').select('*').eq('user_id', q.get('user')).gte('date', periodStart(normPeriod(q.get('period')))).order('date', { ascending: false }).order('start_time', { ascending: false }).limit(1000));
  return { runs: rows.map(mapRun) };
});
route('GET', /^\/api\/admin\/pending$/, async function () {
  var rows = ck(await sb.from('runs').select('*, profiles(name)').eq('verified', false).order('created_at', { ascending: false }).limit(200));
  return { runs: rows.map(mapRun) };
});
route('POST', /^\/api\/admin\/runs\/(\d+)\/verify$/, async function (m, q, b) {
  var r = ck(await sb.from('runs').update({ verified: !!b.ok }).eq('id', m[1]).select('id'));
  if (!r.length) throw fail('기록을 찾을 수 없어요.', 404);
  return { ok: true };
});
route('DELETE', /^\/api\/admin\/runs\/(\d+)$/, async function (m) {
  var r = ck(await sb.from('runs').delete().eq('id', m[1]).select('photo_path'));
  await removePhotos(r.map(function (x) { return x.photo_path; }));
  return { ok: true };
});
route('GET', /^\/api\/admin\/users$/, async function () {
  var rows = ck(await sb.from('profiles').select('id,username,name,created_at').eq('role', 'member').order('name'));
  var s = ck(await sb.from('settings').select('max_members').single());
  return { users: rows, maxMembers: s.max_members };
});
route('POST', /^\/api\/admin\/users\/([0-9a-f-]{36})\/password$/, async function (m, q, b) {
  checkPw(b.password);
  ck(await sb.rpc('admin_reset_password', { p_id: m[1], p_pw: String(b.password) }));
  return { ok: true };
});
route('DELETE', /^\/api\/admin\/users\/([0-9a-f-]{36})$/, async function (m) {
  for (var i = 0; i < 20; i++) {       // 그 사람 사진 폴더를 비움 (최대 2만 장)
    var l = await sb.storage.from(BUCKET).list(m[1], { limit: 1000 });
    if (l.error || !l.data || !l.data.length) break;
    await removePhotos(l.data.map(function (f) { return m[1] + '/' + f.name; }));
  }
  ck(await sb.rpc('admin_delete_user', { p_id: m[1] }));
  return { ok: true };
});
route('GET', /^\/api\/admin\/settings$/, async function () {
  var s = ck(await sb.from('settings').select('join_code,reg_open,max_members').single());
  return { joinCode: s.join_code, regOpen: s.reg_open, maxMembers: s.max_members };
});
route('POST', /^\/api\/admin\/settings$/, async function (m, q, b) {
  var patch = {};
  if (b.joinCode !== undefined) {
    var c = String(b.joinCode).trim();
    if (c.length < 4 || c.length > 20) throw fail('가입 코드는 4~20자로 정해 주세요.');
    patch.join_code = c;
  }
  if (b.regOpen !== undefined) patch.reg_open = !!b.regOpen;
  ck(await sb.from('settings').update(patch).eq('id', 1));
  return { ok: true };
});

function call(path, opts) {
  opts = opts || {};
  var method = opts.method || 'GET', u = new URL(path, 'http://x');
  for (var i = 0; i < routes.length; i++) {
    var r = routes[i], m = r.method === method && u.pathname.match(r.re);
    if (m) return Promise.resolve().then(function () { return r.fn(m, u.searchParams, opts.body || {}); }).catch(function (e) { throw e && e.status !== undefined ? e : mapErr(e); });
  }
  return Promise.reject(fail('알 수 없는 요청: ' + path, 404));
}

window.Data = { call: call, photoUrl: photoUrl, exportCsv: exportCsv, exportJson: exportJson };
})();
