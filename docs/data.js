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
  return { id: r.id, date: r.date, start: r.start_time, end: r.end_time, sec: r.sec, km: Number(r.km), verified: r.verified, photos: r.photos || [], name: r.profiles ? r.profiles.name : undefined };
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
// 정리(삭제)용: 사진 지우기에 실패하면 예외를 던져서, 기록을 지우기 전에 멈추게 함
async function removePhotosStrict(paths) {
  paths = paths.filter(Boolean);
  for (var i = 0; i < paths.length; i += 100) {
    var r = await sb.storage.from(BUCKET).remove(paths.slice(i, i + 100));
    if (r.error) throw fail('사진을 지우지 못했어요: ' + (r.error.message || ''), 400);
  }
}
function flat(rows) { return rows.reduce(function (a, x) { return a.concat(x.photos || []); }, []); }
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
async function allRuns(since, until) {
  var out = [], from = 0, step = 1000;
  for (;;) {
    var qy = sb.from('runs').select('*, profiles(name,username)').gte('date', since);
    if (until) qy = qy.lte('date', until);
    var r = await qy.order('date').order('start_time').range(from, from + step - 1);
    var rows = ck(r); out = out.concat(rows);
    if (rows.length < step) return out;
    from += step;
  }
}
async function saveCsv(rows, name) {
  var tot = {};     // 소대원별 누적 거리(전체 기간) — 모든 CSV에 같이 넣음
  ck(await sb.rpc('admin_summary', { p_since: '0001-01-01' })).forEach(function (x) { tot[x.username] = Number(x.km); });
  rows.sort(function (a, b) { return (a.profiles.name + a.date + a.start_time).localeCompare(b.profiles.name + b.date + b.start_time, 'ko'); });
  var lines = [['이름', '아이디', '날짜', '시작', '종료', '시간', '거리(km)', '누적 거리(km)', '확인', '사진수'].join(',')];
  rows.forEach(function (r) { lines.push([r.profiles.name, r.profiles.username, r.date, r.start_time, r.end_time, clock(r.sec), Number(r.km), Math.round((tot[r.profiles.username] || 0) * 100) / 100, r.verified ? '확인' : '', (r.photos || []).length].map(csvCell).join(',')); });
  download(name, lines.join('\r\n'), 'text/csv');
  return rows.length;
}
async function exportCsv(period) {
  period = normPeriod(period);
  return saveCsv(await allRuns(periodStart(period)), 'run-' + period + '-' + kstToday() + '.csv');
}
async function exportRange(from, to) { return saveCsv(await allRuns(from, to), 'run-' + from + '_' + to + '.csv'); }

/* ---- 검색 ---- */
var SEARCH_PAGE = 50;
async function searchRuns(f, offset, limit) {
  var q = String(f.q || '').trim().toLowerCase(), ids = null;
  if (q) {
    var ps = ck(await sb.from('profiles').select('id,name,username').eq('role', 'member'));
    ids = ps.filter(function (x) { return x.name.toLowerCase().indexOf(q) >= 0 || x.username.indexOf(q) >= 0; }).map(function (x) { return x.id; });
    if (!ids.length) return [];
  }
  var qy = sb.from('runs').select('*, profiles(name,username)');
  if (ids) qy = qy.in('user_id', ids);
  if (/^\d{4}-\d{2}-\d{2}$/.test(f.from || '')) qy = qy.gte('date', f.from);
  if (/^\d{4}-\d{2}-\d{2}$/.test(f.to || '')) qy = qy.lte('date', f.to);
  if (f.status === 'verified') qy = qy.eq('verified', true);
  if (f.status === 'pending') qy = qy.eq('verified', false);
  var minKm = parseFloat(f.minKm);
  if (minKm > 0) qy = qy.gte('km', minKm);
  return ck(await qy.order('date', { ascending: false }).order('start_time', { ascending: false }).range(offset, offset + limit - 1));
}
async function exportSearch(f) {
  var out = [], off = 0;
  for (;;) { var rows = await searchRuns(f, off, 1000); out = out.concat(rows); if (rows.length < 1000) break; off += 1000; }
  return saveCsv(out, 'run-search-' + kstToday() + '.csv');
}

/* ---- 3개월(분기) 단위 보관·정리 ---- */
function quarterEnd(start) { var y = +start.slice(0, 4), m = +start.slice(5, 7) + 2, d = new Date(Date.UTC(y, m, 0)); return d.toISOString().slice(0, 10); }
function currentQuarterStart() { var t = kstToday(), m = +t.slice(5, 7); return t.slice(0, 4) + '-' + pad(Math.floor((m - 1) / 3) * 3 + 1) + '-01'; }
function monthStartKst() { return kstToday().slice(0, 8) + '01'; }
function isDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s || ''); }
async function exportTotals() {
  var rows = ck(await sb.rpc('admin_summary', { p_since: '0001-01-01' }));
  var lines = [['이름', '아이디', '누적 횟수', '누적 시간', '누적 거리(km)', '최근 달린 날', '미확인'].join(',')];
  rows.forEach(function (x) { lines.push([x.name, x.username, Number(x.n), clock(Number(x.sec)), Number(x.km), x.last_date || '', Number(x.unverified)].map(csvCell).join(',')); });
  download('run-totals-' + kstToday() + '.csv', lines.join('\r\n'), 'text/csv');
  return rows.length;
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
function mapSession(rows) {
  var r = Array.isArray(rows) ? rows[0] : rows;
  if (!r) return { session: null, serverNow: null };
  return { session: r.started ? { started: r.started, ended: r.ended || null } : null, serverNow: r.server_now };
}
route('GET', /^\/api\/session$/, async function () { return mapSession(ck(await sb.rpc('run_state'))); });
route('POST', /^\/api\/session\/start$/, async function () { return mapSession(ck(await sb.rpc('run_start'))); });
route('POST', /^\/api\/session\/stop$/, async function () { return mapSession(ck(await sb.rpc('run_stop'))); });
route('POST', /^\/api\/session\/cancel$/, async function () { ck(await sb.rpc('run_cancel')); return { ok: true }; });
route('GET', /^\/api\/admin\/active$/, async function () {
  var rows = ck(await sb.rpc('admin_active'));
  return { active: rows.map(function (r) { return { id: r.id, name: r.name, username: r.username, started: r.started }; }), serverNow: rows.length ? rows[0].server_now : null };
});
route('POST', /^\/api\/admin\/active\/([0-9a-f-]{36})\/cancel$/, async function (m) { ck(await sb.rpc('admin_cancel_session', { p_id: m[1] })); return { ok: true }; });

route('POST', /^\/api\/runs$/, async function (m, q, b) {
  var uid = (await sb.auth.getSession()).data.session;
  if (!uid) throw fail('로그인이 필요해요.', 401);
  uid = uid.user.id;
  var km = Math.round(Number(b.km) * 100) / 100;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) throw fail('날짜를 확인하세요.');
  if (!(km >= 0.1 && km <= 200)) throw fail('거리는 0.1~200km 사이로 입력하세요.');
  var shots = Array.isArray(b.photos) ? b.photos : [];
  if (shots.length < 1) throw fail('증빙 사진이 필요해요.');
  if (shots.length > 3) throw fail('사진은 최대 3장까지예요.');
  for (var i = 0; i < shots.length; i++) if (typeof shots[i] !== 'string' || shots[i].indexOf('data:image/jpeg') !== 0) throw fail('사진 형식이 올바르지 않아요.');
  var paths = [];
  for (var j = 0; j < shots.length; j++) {
    var blob = await dataUrlToBlob(shots[j]);
    var path = uid + '/' + Date.now() + '-' + j + Math.random().toString(36).slice(2, 8) + '.jpg';
    var up = await sb.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false });
    if (up.error) { await removePhotos(paths); throw fail('사진을 올리지 못했어요: ' + up.error.message, up.error.statusCode || 400); }
    paths.push(path);
  }
  // 시작·종료 시각은 서버의 START/STOP 기록에서만 가져와요 (여기서 보내지 않음)
  var rs = await sb.rpc('run_submit', { p_km: km, p_photos: paths, p_date: b.date });
  if (rs.error) { await removePhotos(paths); throw mapErr(rs.error, rs.status); }
  var got = await sb.from('runs').select('*').eq('id', rs.data).single();
  if (got.error) throw mapErr(got.error, got.status);
  return { run: mapRun(got.data) };
});
route('DELETE', /^\/api\/runs\/(\d+)$/, async function (m) {
  var r = ck(await sb.from('runs').delete().eq('id', m[1]).select('photos'));
  if (!r.length) throw fail('확인된 기록은 삭제할 수 없어요.', 403);
  await removePhotos(flat(r));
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
route('POST', /^\/api\/admin\/runs\/verify-bulk$/, async function (m, q, b) {
  var ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter(function (x) { return x > 0; });
  if (!ids.length) throw fail('확인할 기록을 고르세요.');
  if (ids.length > 200) throw fail('한 번에 200건까지 확인할 수 있어요.');
  var r = ck(await sb.from('runs').update({ verified: true }).in('id', ids).select('id'));
  return { ok: true, n: r.length };
});
route('DELETE', /^\/api\/admin\/runs\/(\d+)$/, async function (m) {
  var r = ck(await sb.from('runs').delete().eq('id', m[1]).select('photos'));
  await removePhotos(flat(r));
  return { ok: true };
});
route('GET', /^\/api\/admin\/search$/, async function (m, q) {
  var off = Math.max(0, parseInt(q.get('offset') || '0', 10) || 0);
  var rows = await searchRuns({ q: q.get('q'), from: q.get('from'), to: q.get('to'), status: q.get('status'), minKm: q.get('minKm') }, off, SEARCH_PAGE + 1);
  return { runs: rows.slice(0, SEARCH_PAGE).map(mapRun), hasMore: rows.length > SEARCH_PAGE };
});
route('POST', /^\/api\/admin\/autopurge$/, async function () {
  var s = ck(await sb.from('settings').select('photo_cycle').single());
  if (s.photo_cycle === 'off') return { runs: 0, photos: 0, cycle: 'off' };
  var cutoff = s.photo_cycle === 'month' ? monthStartKst() : currentQuarterStart();
  var nRuns = 0, nPhotos = 0;
  for (var guard = 0; guard < 500; guard++) {
    var rows = ck(await sb.rpc('admin_photo_candidates', { p_before: cutoff }));
    if (!rows.length) break;
    var paths = flat(rows), ids = rows.map(function (x) { return x.id; });
    await removePhotosStrict(paths);
    ck(await sb.from('runs').update({ photos: [] }).in('id', ids).select('id'));
    nRuns += ids.length; nPhotos += paths.length;
  }
  return { runs: nRuns, photos: nPhotos, cycle: s.photo_cycle };
});
route('GET', /^\/api\/admin\/archive$/, async function () {
  var rows = ck(await sb.rpc('admin_archive_stats')), cur = currentQuarterStart();
  return { quarters: rows.map(function (x) { var s = String(x.q_start).slice(0, 10); return { start: s, end: quarterEnd(s), runs: Number(x.n_runs), photos: Number(x.n_photos), closed: s < cur }; }) };
});
route('POST', /^\/api\/admin\/archive\/purge$/, async function (m, q, b) {
  if (!isDate(b.from) || !isDate(b.to) || b.from > b.to) throw fail('기간이 올바르지 않아요.');
  if (b.mode !== 'photos' && b.mode !== 'all') throw fail('삭제 방식이 올바르지 않아요.');
  if (b.to >= currentQuarterStart()) throw fail('진행 중인 분기는 정리할 수 없어요. 분기가 끝난 뒤에 해 주세요.');
  var nRuns = 0, nPhotos = 0, last = 0;
  for (var guard = 0; guard < 500; guard++) {
    var qy = sb.from('runs').select('id,photos').gte('date', b.from).lte('date', b.to);
    if (b.mode === 'photos') qy = qy.gt('id', last);
    var rows = ck(await qy.order('id').limit(200));
    if (!rows.length) break;
    var paths = flat(rows);
    await removePhotosStrict(paths);
    var ids = rows.map(function (x) { return x.id; });
    if (b.mode === 'all') ck(await sb.from('runs').delete().in('id', ids).select('id'));
    else { ck(await sb.from('runs').update({ photos: [] }).in('id', ids).select('id')); last = ids[ids.length - 1]; }
    nRuns += ids.length; nPhotos += paths.length;
  }
  return { runs: nRuns, photos: nPhotos };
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
  var s = ck(await sb.from('settings').select('join_code,reg_open,max_members,photo_cycle').single());
  return { joinCode: s.join_code, regOpen: s.reg_open, maxMembers: s.max_members, photoCycle: s.photo_cycle };
});
route('POST', /^\/api\/admin\/settings$/, async function (m, q, b) {
  var patch = {};
  if (b.joinCode !== undefined) {
    var c = String(b.joinCode).trim();
    if (c.length < 4 || c.length > 20) throw fail('가입 코드는 4~20자로 정해 주세요.');
    patch.join_code = c;
  }
  if (b.regOpen !== undefined) patch.reg_open = !!b.regOpen;
  if (b.photoCycle !== undefined) {
    if (['quarter', 'month', 'off'].indexOf(b.photoCycle) < 0) throw fail('정리 주기가 올바르지 않아요.');
    patch.photo_cycle = b.photoCycle;
  }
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

window.Data = { call: call, photoUrl: photoUrl, exportCsv: exportCsv, exportRange: exportRange, exportSearch: exportSearch, exportTotals: exportTotals, exportJson: exportJson };
})();
