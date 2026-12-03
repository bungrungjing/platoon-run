import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import fs from 'node:fs';
import assert from 'node:assert/strict';

const db = new PGlite({ extensions: { pgcrypto } });
// ----- Supabase 환경 흉내 (auth / storage 스키마, 역할) -----
await db.exec(`
create schema extensions; create schema auth; create schema storage;
create role anon nologin; create role authenticated nologin;
create table auth.users (id uuid primary key default gen_random_uuid(), email text unique, encrypted_password text, raw_user_meta_data jsonb default '{}', updated_at timestamptz);
create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid references auth.users(id) on delete cascade);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claims', true)::jsonb->>'sub','')::uuid $$;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql as $$ select (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $$;
grant usage on schema public, auth, storage, extensions to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant select, insert, delete on storage.objects to authenticated;
`);
await db.exec(`create extension if not exists pgcrypto with schema extensions;`);
// v1(사진 1장) 로 설치돼 있던 DB 에 새 setup.sql 을 다시 실행해도 기록·사진이 보존되는지
await db.exec(fs.readFileSync('/tmp/setup_v1.sql', 'utf8'));
await db.exec(`insert into auth.users (id, email, raw_user_meta_data) values ('00000000-0000-0000-0000-0000000000aa','old@x.test',('{"username":"old","name":"옛날","code":"' || (select join_code from settings) || '"}')::jsonb);
  insert into runs (user_id,date,start_time,end_time,km,photo_path) values ('00000000-0000-0000-0000-0000000000aa', (now() at time zone 'Asia/Seoul')::date, '05:00','05:30',3,'00000000-0000-0000-0000-0000000000aa/old.jpg')`);
await db.exec(fs.readFileSync('supabase/setup.sql', 'utf8'));
await db.exec(fs.readFileSync('supabase/setup.sql', 'utf8')); // 두 번 실행해도 안전한지(재실행)
const mig = (await db.query(`select photos from runs where user_id='00000000-0000-0000-0000-0000000000aa'`)).rows;
assert.deepEqual(mig[0].photos, ['00000000-0000-0000-0000-0000000000aa/old.jpg']);
assert.equal((await db.query(`select 1 from information_schema.columns where table_name='runs' and column_name='photo_path'`)).rows.length, 0);
await db.exec(`delete from auth.users where id='00000000-0000-0000-0000-0000000000aa'`);
console.log('  ✔ v1 → v2 이전: 기록·사진 보존, 재실행 안전'); 

let pass = 0;
const ok = (n) => { pass++; console.log('  ✔', n); };
async function as(uid, fn) {          // uid=null → anon
  await db.exec(`reset role; select set_config('request.jwt.claims', '${uid ? JSON.stringify({ sub: uid, role: 'authenticated' }) : ''}', false); set role ${uid ? 'authenticated' : 'anon'};`);
  try { return await fn(); } finally { await db.exec('reset role;'); }
}
const q = async (sql, p) => (await db.query(sql, p)).rows;
async function signup(u, name, code) {
  return db.query(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`,
    [u + '@x.test', JSON.stringify({ username: u, name, code })]);
}
async function throws(p, re) { try { await p; } catch (e) { assert.match(String(e.message), re); return; } assert.fail('예외가 나야 함'); }

const code = (await q('select join_code from settings'))[0].join_code;
assert.match(code, /^[0-9A-F]{8}$/); ok('가입 코드 자동 생성(8자리)');

console.log('가입');
await throws(signup('kim', '김일병', 'WRONG'), /가입 코드/); ok('틀린 코드 거부');
await throws(signup('Kim!', '김', code), /check|violates/i); ok('이상한 아이디 거부');
const kim = (await signup('kim', '김일병', code.toLowerCase())).rows[0].id; ok('코드 대소문자 무관 가입');
assert.equal((await q(`select raw_user_meta_data from auth.users where id=$1`, [kim]))[0].raw_user_meta_data.code, undefined); ok('가입코드가 사용자 정보에 남지 않음');
const lee = (await signup('lee', '이상병', code)).rows[0].id;
await throws(signup('lee', '또이', code), /unique|duplicate/i); ok('아이디 중복 거부');
await db.exec(`update settings set max_members=3`);
const cmd = (await signup('cmd', '소대장', code)).rows[0].id;
await throws(signup('park', '박', code), /정원/); ok('정원 초과 거부');
await db.exec(`update profiles set role='admin' where id='${cmd}'`);
const park = (await signup('park', '박', code)).rows[0].id; ok('관리자는 정원에 포함되지 않음');
await db.exec(`update settings set reg_open=false`);
await throws(signup('choi', '최', code), /닫혀/); ok('가입 닫힘 거부');
assert.equal((await as(null, () => q('select join_open() as s')))[0].s, 'closed');
await db.exec(`update settings set reg_open=true, max_members=40`);
assert.equal((await as(null, () => q('select join_open() as s')))[0].s, 'ok'); ok('anon join_open');
assert.ok((await as(null, () => q('select ping() as t')))[0].t); ok('anon ping');

console.log('anon 차단');
await throws(as(null, () => q('select * from runs')), /permission denied/); ok('anon 은 runs 못 읽음');
await throws(as(null, () => q('select * from settings')), /permission denied/); ok('anon 은 settings 못 읽음');
await throws(as(null, () => q('select admin_summary(current_date)')), /permission denied/); ok('anon 은 관리자 함수 못 씀');

console.log('소속원 권한');
const today = (await q(`select (now() at time zone 'Asia/Seoul')::date::text d`))[0].d;
const ins = async (uid, o = {}) => { await db.exec('reset role;'); return q(`insert into runs (user_id,date,start_time,end_time,km,photos,verified) values ($1,$2,$3,$4,$5,$6,$7) returning *`,
  [uid, o.date || today, o.s || '06:00', o.e || '06:30', o.km ?? 5.2, o.p || [`${uid}/a${Math.random()}.jpg`], o.v ?? false]); };   // 시험 준비용(관리자 권한)
// START → STOP 한 뒤 시각을 원하는 값으로 되돌려 놓는 도우미 (서버 시계를 흉내)
async function clockRun(uid, s, e, d = today) {
  await as(uid, () => q('select * from run_start()')); await as(uid, () => q('select * from run_stop()'));
  await db.exec(`reset role; update run_sessions set started_at = ((date '${d}' + time '${s}') at time zone 'Asia/Seoul'), ended_at = ((date '${d}' + time '${e}') at time zone 'Asia/Seoul') where user_id='${uid}'`);
}
const submit = (uid, km, photos, date) => as(uid, () => q('select run_submit($1,$2,$3) as id', [km, photos, date]));
const r1 = (await ins(kim))[0];
assert.equal(r1.sec, 1800); assert.equal(r1.km, '5.20'); ok('기록 저장 시 시간 자동 계산(30분)');
assert.equal((await ins(kim, { s: '23:50', e: '00:20', p: [`${kim}/n.jpg`] }))[0].sec, 1800); ok('자정 넘김 계산');
await throws(as(kim, () => db.query(`insert into runs (user_id,date,start_time,end_time,km,photos) values ($1,$2,'06:00','06:30',5,$3)`, [kim, today, [`${kim}/h.jpg`]])), /permission denied|row-level/); ok('소속원은 기록을 직접 만들 수 없음(시각 조작 불가)');
await throws(as(lee, () => db.query(`insert into run_sessions (user_id, started_at) values ($1, now() - interval '3 hours')`, [lee])), /permission denied|row-level/); ok('시계 테이블도 직접 조작 불가');

console.log('START / STOP 시계');
await throws(as(kim, () => q('select * from run_stop()')), /진행 중인 기록이 없어요/); ok('START 없이 STOP 불가');
await throws(submit(kim, 5, [`${kim}/s.jpg`], today), /STOP/); ok('START·STOP 없이 저장 불가');
const s0 = (await as(kim, () => q('select * from run_start()')))[0];
assert.ok(s0.started && s0.ended === null && s0.server_now); ok('START → 시작 시각은 서버 시계');
const s0b = (await as(kim, () => q('select * from run_start()')))[0];
assert.equal(String(s0b.started), String(s0.started)); ok('START 를 또 눌러도 시작 시각 그대로(되돌리기·덮어쓰기 불가)');
assert.equal((await as(kim, () => q('select * from run_state()')))[0].ended, null); ok('앱을 닫았다 열어도 상태 유지(run_state)');
await throws(submit(kim, 5, [`${kim}/s.jpg`], today), /STOP/); ok('STOP 전에는 저장 불가');
await throws(as(kim, () => q('select * from admin_active()')), /forbidden/); ok('소속원은 ON 명단 불가');
const on1 = await as(cmd, () => q('select * from admin_active()'));
assert.equal(on1.length, 1); assert.equal(on1[0].name, '김일병'); ok('관리자 ON 명단에 뜸');
await throws(as(lee, () => q(`select admin_cancel_session('${kim}')`)), /forbidden/); ok('소속원은 남의 시계 못 지움');
await as(kim, () => q('select run_cancel()'));
assert.equal((await as(cmd, () => q('select * from admin_active()'))).length, 0); ok('취소하면 ON 에서 사라짐');
await as(kim, () => q('select * from run_start()'));
await as(cmd, () => q(`select admin_cancel_session('${kim}')`));
assert.equal((await q('select count(*)::int c from run_sessions'))[0].c, 0); ok('관리자가 START 만 하고 잊은 시계를 지울 수 있음');
await clockRun(kim, '07:00', '07:40');
await throws(as(kim, () => q('select * from run_start()')), /저장하지 않은 기록/); ok('저장 안 한 기록이 있으면 새 START 불가');
await throws(submit(kim, 500, [`${kim}/s.jpg`], today), /check/i); ok('거리 범위 제한');
await throws(submit(kim, 5, [`${lee}/x.jpg`], today), /증빙 사진/); ok('남의 사진 경로 불가');
await throws(submit(kim, 5, [], today), /증빙 사진/); ok('사진 0장 거부');
await throws(submit(kim, 5, [`${kim}/1.jpg`, `${kim}/2.jpg`, `${kim}/3.jpg`, `${kim}/4.jpg`], today), /증빙 사진/); ok('사진 4장 거부');
await throws(submit(kim, 5, [`${kim}/ok.jpg`, `${lee}/no.jpg`], today), /증빙 사진/); ok('3장 중 1장이라도 남의 폴더면 거부');
await throws(submit(kim, 5, [`${kim}/s.jpg`], '2099-01-01'), /날짜/); ok('미래 날짜 거부');
await throws(submit(kim, 5, [`${kim}/s.jpg`], '2000-01-01'), /날짜/); ok('1년 넘은 날짜 거부');
const sid = (await submit(kim, 4.5, [`${kim}/s.jpg`], today))[0].id;
const sr = (await q('select * from runs where id=$1', [sid]))[0];
assert.equal(sr.start_time, '07:00'); assert.equal(sr.end_time, '07:40'); assert.equal(sr.sec, 2400); assert.equal(sr.verified, false); ok('저장: 시각은 서버 시계 값(한국시간), 40분, 미확인');
assert.equal((await q('select count(*)::int c from run_sessions'))[0].c, 0); ok('저장하면 시계 비워짐(재사용 불가)');
await throws(submit(kim, 4.5, [`${kim}/s2.jpg`], today), /STOP/); ok('같은 STOP 으로 두 번 저장 불가');
await clockRun(kim, '07:00', '07:40');
await throws(submit(kim, 4.5, [`${kim}/s3.jpg`], today), /unique|duplicate/i); ok('같은 날짜·시각 기록 중복 거부');
await as(kim, () => q('select run_cancel()'));
await clockRun(kim, '09:00', '09:00');
await throws(submit(kim, 4.5, [`${kim}/s4.jpg`], today), /1분도 안/); ok('1분 미만은 거부');
await as(kim, () => q('select run_cancel()'));
await clockRun(kim, '10:00', '10:30', '2026-01-05');
const olddate = (await submit(kim, 3, [`${kim}/s5.jpg`], today))[0].id;
assert.equal((await q('select date::text d from runs where id=$1', [olddate]))[0].d, today); ok('날짜는 바꿔서 저장 가능(시각은 그대로)');
await db.exec(`delete from runs where id in (${sid}, ${olddate})`);
await as(lee, () => ins(lee, { km: 12 }));
assert.equal((await as(kim, () => q('select * from runs'))).length, 2); ok('내 기록만 보임');
assert.equal((await as(kim, () => q('select * from profiles'))).length, 1); ok('내 프로필만 보임');
assert.equal((await as(kim, () => q('select * from settings'))).length, 0); ok('가입코드(settings) 안 보임');
assert.equal((await as(kim, () => db.query(`update runs set km=99 where id=$1`, [r1.id]))).affectedRows, 0); ok('본인 기록 수정 불가');
assert.equal((await as(kim, () => db.query(`update profiles set role='admin' where id=$1`, [kim]))).affectedRows, 0); ok('스스로 관리자 승격 불가');
await throws(as(kim, () => q('select admin_summary(current_date)')), /forbidden/); ok('소속원은 관리자 함수 불가');
await throws(as(kim, () => q(`select admin_delete_user('${lee}')`)), /forbidden/); ok('소속원은 남 삭제 불가');

console.log('관리자');
assert.equal((await as(cmd, () => q('select * from runs'))).length, 3); ok('관리자는 전체 기록 조회');
assert.equal((await as(cmd, () => q('select * from settings'))).length, 1); ok('관리자는 설정 조회');
assert.equal((await as(cmd, () => db.query(`update runs set verified=true where id=$1`, [r1.id]))).affectedRows, 1); ok('확인 처리');
assert.equal((await as(kim, () => db.query(`delete from runs where id=$1`, [r1.id]))).affectedRows, 0); ok('확인된 기록은 본인 삭제 불가');
const sum = await as(cmd, () => q(`select * from admin_summary('0001-01-01')`));
assert.equal(sum[0].name, '이상병'); assert.equal(Number(sum[0].km), 12); assert.equal(sum.length, 3); ok('요약: 거리 순 정렬, 관리자 제외');
assert.equal(Number(sum.find((x) => x.name === '김일병').unverified), 1); ok('미확인 건수');
const pend = await as(cmd, () => q(`select r.id, p.name from runs r join profiles p on p.id=r.user_id where not r.verified`));
assert.equal(pend.length, 2); ok('검수 대기 목록');
const kr = (await as(kim, () => q('select id from runs where not verified')))[0];
assert.equal((await as(kim, () => db.query(`delete from runs where id=$1`, [kr.id]))).affectedRows, 1); ok('확인 전 기록은 본인 삭제 가능');
await as(cmd, () => q(`select admin_reset_password('${kim}', 'newpass1')`));
const hash = (await q(`select encrypted_password p, extensions.crypt('newpass1', encrypted_password) = encrypted_password as ok from auth.users where id=$1`, [kim]))[0];
assert.ok(hash.ok); ok('비밀번호 초기화(bcrypt)');
await throws(as(cmd, () => q(`select admin_reset_password('${kim}', '123')`)), /6자/); ok('짧은 비밀번호 거부');
await throws(as(cmd, () => q(`select admin_reset_password('${cmd}', 'newpass1')`)), /소속원이 아니에요/); ok('관리자 계정은 초기화 대상 아님');
await as(cmd, () => q(`select admin_delete_user('${lee}')`));
assert.equal((await q(`select count(*)::int c from runs where user_id=$1`, [lee]))[0].c, 0);
assert.equal((await q(`select count(*)::int c from profiles where id=$1`, [lee]))[0].c, 0); ok('소속원 삭제 시 기록도 함께 삭제');
await throws(as(cmd, () => q(`update settings set join_code='abc'`)), /check/i); ok('가입코드 4자 미만 거부');

console.log('사진 저장소 정책');
const sp = await q(`select file_size_limit, public from storage.buckets where id='photos'`);
assert.equal(Number(sp[0].file_size_limit), 1048576); assert.equal(sp[0].public, false); ok('비공개 버킷, 1MB 제한');
const put = (uid, name) => as(uid, () => q(`insert into storage.objects (bucket_id, name) values ('photos', $1)`, [name]));
await put(park, `${park}/p1.jpg`); ok('본인 폴더에 업로드');
await throws(put(park, `${kim}/hack.jpg`), /row-level security/); ok('남의 폴더에 업로드 불가');
assert.equal((await as(kim, () => q(`select * from storage.objects`))).length, 0); ok('남의 사진 못 봄');
assert.equal((await as(cmd, () => q(`select * from storage.objects`))).length, 1); ok('관리자는 모든 사진 봄');
// 확인된 기록의 사진은 본인이 못 지움
const r2 = (await as(park, () => ins(park, { p: [`${park}/p1.jpg`] })))[0];
await as(cmd, () => db.query(`update runs set verified=true where id=$1`, [r2.id]));
assert.equal((await as(park, () => db.query(`delete from storage.objects where name=$1`, [`${park}/p1.jpg`]))).affectedRows, 0); ok('확인된 기록의 사진은 본인 삭제 불가');
assert.equal((await as(cmd, () => db.query(`delete from storage.objects where name=$1`, [`${park}/p1.jpg`]))).affectedRows, 1); ok('관리자는 사진 삭제 가능');

console.log('사진 3장 · 분기 보관');
const ph = (uid, n, s) => Array.from({ length: n }, (_, i) => `${uid}/m${s}${i}.jpg`);
const three = (await as(kim, () => ins(kim, { s: '11:00', e: '11:30', p: ph(kim, 3, 'a') })))[0];
assert.equal(three.photos.length, 3); ok('사진 3장까지 저장');
// 확인된 기록의 사진(3장 중 어느 것이든)은 본인이 못 지움
await put(kim, `${kim}/ma0.jpg`);
await as(cmd, () => db.query(`update runs set verified=true where id=$1`, [three.id]));
assert.equal((await as(kim, () => db.query(`delete from storage.objects where name=$1`, [`${kim}/ma0.jpg`]))).affectedRows, 0); ok('확인된 기록의 사진은 3장 중 어느 것도 본인 삭제 불가');
// 분기 통계
await db.exec(`insert into runs (user_id,date,start_time,end_time,km,photos,verified) values ('${park}','2026-02-10','06:00','06:30',4,array['${park}/q1.jpg','${park}/q2.jpg'],true)`).catch(() => {});
const stats = await as(cmd, () => q(`select * from admin_archive_stats()`));
assert.ok(stats.length >= 1 && Number(stats.reduce((a, x) => a + Number(x.n_runs), 0)) === (await q('select count(*)::int c from runs'))[0].c); ok('분기별 통계 합계 = 전체 기록 수');
await throws(as(kim, () => q(`select * from admin_archive_stats()`)), /forbidden/); ok('소속원은 통계 불가');
// 사진만 정리(관리자): 기록은 남고 사진 배열만 비워짐
assert.equal((await as(cmd, () => db.query(`update runs set photos='{}' where id=$1`, [three.id]))).affectedRows, 1); ok('관리자는 사진만 비울 수 있음(기록 유지)');
assert.equal((await as(kim, () => db.query(`update runs set photos='{}' where id=$1`, [three.id]))).affectedRows, 0); ok('소속원은 불가');
// 자동 정리 후보: 확인됨 + 기준일 이전 + 사진 있음
await db.exec(`insert into runs (user_id,date,start_time,end_time,km,photos,verified) values
  ('${kim}', current_date - 100, '05:00','05:30',3, array['${kim}/c1.jpg'], true),
  ('${kim}', current_date - 100, '05:40','06:10',3, array['${kim}/c2.jpg'], false),
  ('${kim}', current_date - 100, '06:20','06:50',3, '{}', true)`);
const cand = await as(cmd, () => q(`select * from admin_photo_candidates(current_date - 50)`));
const mine = cand.filter((x) => x.photos.some((p) => p.startsWith(kim + '/c')));
assert.equal(mine.length, 1); assert.deepEqual(mine[0].photos, [`${kim}/c1.jpg`]); ok('자동 정리 후보: 확인됨·사진 있는 기록만 (미확인·이미 비운 기록 제외)');
assert.equal((await as(cmd, () => q(`select * from admin_photo_candidates(current_date - 400)`))).length, 0); ok('기준일 이후 기록은 후보 아님');
await throws(as(kim, () => q(`select * from admin_photo_candidates(current_date)`)), /forbidden/); ok('소속원은 후보 목록 불가');
assert.equal((await as(cmd, () => q(`select photo_cycle from settings`)))[0].photo_cycle, 'quarter'); ok('자동 정리 주기 기본값=분기');
await throws(as(cmd, () => q(`update settings set photo_cycle='weekly'`)), /check/i); ok('이상한 주기 값 거부');
// 기간 삭제(관리자)
const del = await as(cmd, () => db.query(`delete from runs where date >= '2026-01-01' and date <= '2026-03-31'`));
ok('관리자 기간 삭제 실행(' + del.affectedRows + '건)');

console.log(`\n전체 통과: ${pass}개`);
