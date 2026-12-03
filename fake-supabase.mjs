// 진짜 SQL(RLS 포함)이 올라간 pglite 위에서 supabase-js 처럼 동작하는 테스트용 가짜 클라이언트
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import fs from 'node:fs';

export async function makeBackend() {
  const db = new PGlite({ extensions: { pgcrypto }, parsers: { 1082: (v) => v } });   // date → 'YYYY-MM-DD' 문자열 (PostgREST와 동일)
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
create extension if not exists pgcrypto with schema extensions;`);
  await db.exec(fs.readFileSync(new URL('./supabase/setup.sql', import.meta.url), 'utf8'));

  let lock = Promise.resolve();
  const withRole = (uid, fn) => {            // 한 번에 하나씩, 역할(role)을 바꿔 실행
    const run = lock.then(async () => {
      await db.exec(`reset role; select set_config('request.jwt.claims', '${uid ? JSON.stringify({ sub: uid, role: 'authenticated' }) : ''}', false); set role ${uid ? 'authenticated' : 'anon'};`);
      try { return await fn(); } finally { await db.exec('reset role;'); }
    });
    lock = run.catch(() => {});
    return run;
  };
  const admin = (fn) => { const run = lock.then(async () => { await db.exec('reset role;'); return fn(); }); lock = run.catch(() => {}); return run; };
  const perr = (e) => ({ message: e.message, code: e.code });
  const files = new Map();

  function client(store) {
    const uid = () => store.session && store.session.user.id;
    const auth = {
      async getSession() { return { data: { session: store.session || null }, error: null }; },
      async getUser() { return { data: { user: store.session ? store.session.user : null }, error: null }; },
      async signOut() { store.session = null; return { error: null }; },
      async signInWithPassword({ email, password }) {
        const r = await admin(() => db.query(`select id, email from auth.users where email=$1 and encrypted_password = extensions.crypt($2, encrypted_password)`, [email, password]));
        if (!r.rows.length) return { data: {}, error: { message: 'Invalid login credentials', status: 400 } };
        store.session = { user: { id: r.rows[0].id, email } };
        return { data: { session: store.session, user: store.session.user }, error: null };
      },
      async signUp({ email, password, options }) {
        if (password.length < 6) return { data: {}, error: { message: 'Password should be at least 6 characters.', status: 422 } };
        try {
          const r = await admin(() => db.query(`insert into auth.users (email, encrypted_password, raw_user_meta_data) values ($1, extensions.crypt($2, extensions.gen_salt('bf')), $3) returning id`, [email, password, JSON.stringify(options.data)]));
          store.session = { user: { id: r.rows[0].id, email } };
          return { data: { session: store.session, user: store.session.user }, error: null };
        } catch (e) {
          if (/auth_users_email_key|users_email_key|duplicate key/.test(e.message) && /email/.test(e.message)) return { data: {}, error: { message: 'User already registered', status: 422 } };
          return { data: {}, error: { message: 'Database error saving new user', status: 500 } };   // 실제 Supabase도 트리거 오류를 이렇게만 알려줌
        }
      },
      async updateUser({ password }) {
        await admin(() => db.query(`update auth.users set encrypted_password = extensions.crypt($1, extensions.gen_salt('bf')) where id=$2`, [password, uid()]));
        return { data: {}, error: null };
      },
    };

    function builder(table) {
      const st = { op: 'select', cols: '*', where: [], order: [], lim: null, range: null, single: null, body: null, ret: false };
      const params = [];
      const p = (v) => { params.push(v); return '$' + params.length; };
      const colList = () => {
        const parts = []; let rest = st.cols;
        const embed = /(\w+)\(([^)]*)\)/g; let m;
        while ((m = embed.exec(st.cols))) { parts.push(`(select to_jsonb(x) from (select ${m[2]} from public.${m[1]} e where e.id = t.user_id) x) as ${m[1]}`); rest = rest.replace(m[0], ''); }
        rest = rest.split(',').map((s) => s.trim()).filter(Boolean).map((c) => (c === '*' ? 't.*' : 't.' + c));
        return rest.concat(parts).join(', ');
      };
      const whereSql = () => (st.where.length ? ' where ' + st.where.map(([c, o, v]) => (o === 'in' ? `t.${c} = any(${p(v)})` : `t.${c} ${o} ${p(v)}`)).join(' and ') : '');
      const api = {
        select(cols = '*') { if (st.op === 'select') st.cols = cols; else { st.ret = true; st.cols = cols; } return api; },
        eq(c, v) { st.where.push([c, '=', v]); return api; }, gte(c, v) { st.where.push([c, '>=', v]); return api; }, lte(c, v) { st.where.push([c, '<=', v]); return api; }, gt(c, v) { st.where.push([c, '>', v]); return api; }, in(c, v) { st.where.push([c, 'in', v]); return api; },
        order(c, o = {}) { st.order.push(`t.${c} ${o.ascending === false ? 'desc' : 'asc'}`); return api; },
        limit(n) { st.lim = n; return api; }, range(a, b) { st.range = [a, b]; return api; },
        maybeSingle() { st.single = 'maybe'; return api; }, single() { st.single = 'one'; return api; },
        insert(b) { st.op = 'insert'; st.body = b; return api; }, update(b) { st.op = 'update'; st.body = b; return api; }, delete() { st.op = 'delete'; return api; },
        then(res, rej) { return exec().then(res, rej); },
      };
      async function exec() {
        let sql;
        if (st.op === 'select') {
          sql = `select ${colList()} from public.${table} t${whereSql()}`;
          if (st.order.length) sql += ' order by ' + st.order.join(', ');
          if (st.range) sql += ` limit ${st.range[1] - st.range[0] + 1} offset ${st.range[0]}`; else if (st.lim) sql += ` limit ${st.lim}`;
        } else if (st.op === 'insert') {
          const ks = Object.keys(st.body);
          sql = `insert into public.${table} as t (${ks.join(',')}) values (${ks.map((k) => p(st.body[k])).join(',')}) returning ${colList()}`;
        } else if (st.op === 'update') {
          const ks = Object.keys(st.body);
          const set = ks.map((k) => `${k} = ${p(st.body[k])}`).join(', ');
          sql = `update public.${table} as t set ${set}${whereSql()} returning ${colList()}`;
        } else sql = `delete from public.${table} as t${whereSql()} returning ${colList()}`;
        try {
          const r = await withRole(uid(), () => db.query(sql, params));
          let rows = r.rows;
          if (st.op !== 'select' && !st.ret) rows = null;
          if (st.single === 'one') { if (!rows || rows.length !== 1) return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116' }, status: 406 }; rows = rows[0]; }
          else if (st.single === 'maybe') rows = rows && rows.length ? rows[0] : null;
          return { data: rows, error: null, status: 200 };
        } catch (e) { return { data: null, error: perr(e), status: e.code === '42501' ? 403 : 400 }; }
      }
      return api;
    }
    const scalar = new Set(['join_open', 'ping', 'run_submit']);
    return {
      auth,
      from: builder,
      async rpc(name, args = {}) {
        const keys = Object.keys(args);
        const sql = `select * from public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(',')})`;
        try {
          const r = await withRole(uid(), () => db.query(sql, keys.map((k) => args[k])));
          if (scalar.has(name)) return { data: Object.values(r.rows[0])[0], error: null };
          return { data: ['admin_summary', 'admin_archive_stats', 'admin_photo_candidates', 'admin_active', 'run_state', 'run_start', 'run_stop'].includes(name) ? r.rows : null, error: null };
        } catch (e) { return { data: null, error: perr(e), status: 400 }; }
      },
      storage: {
        from: (bucket) => ({
          async upload(path, blob, o) {
            if (blob.size > 1048576) return { data: null, error: { message: 'The object exceeded the maximum allowed size', statusCode: 413 } };
            if (o.contentType !== 'image/jpeg') return { data: null, error: { message: 'mime type not supported', statusCode: 415 } };
            try { await withRole(uid(), () => db.query(`insert into storage.objects (bucket_id,name) values ($1,$2)`, [bucket, path])); files.set(path, blob.size); return { data: { path }, error: null }; }
            catch (e) { return { data: null, error: { message: e.message, statusCode: 403 } }; }
          },
          async remove(paths) {
            const r = await withRole(uid(), () => db.query(`delete from storage.objects where bucket_id=$1 and name = any($2) returning name`, [bucket, paths]));
            r.rows.forEach((x) => files.delete(x.name)); return { data: r.rows, error: null };
          },
          async list(folder) {
            const r = await withRole(uid(), () => db.query(`select name from storage.objects where bucket_id=$1 and name like $2`, [bucket, folder + '/%']));
            return { data: r.rows.map((x) => ({ name: x.name.slice(folder.length + 1) })), error: null };
          },
          async createSignedUrl(path) {
            const r = await withRole(uid(), () => db.query(`select 1 from storage.objects where bucket_id=$1 and name=$2`, [bucket, path]));
            if (!r.rows.length) return { data: null, error: { message: 'Object not found' } };
            return { data: { signedUrl: 'https://files.test/' + path + '?token=x' }, error: null };
          },
        }),
      },
    };
  }
  return { db, client, files, admin };
}
