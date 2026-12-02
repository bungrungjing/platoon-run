-- ============================================================
-- 소대 런닝 기록 — Supabase 초기 설정 (한 번만 실행)
-- Supabase 대시보드 > SQL Editor 에 통째로 붙여넣고 [Run] 하세요.
-- ============================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------- 설정 (가입 코드, 정원) ----------
create table if not exists public.settings (
  id          int primary key default 1 check (id = 1),
  join_code   text    not null check (char_length(join_code) between 4 and 20),
  reg_open    boolean not null default true,
  max_members int     not null default 40 check (max_members between 1 and 200)
);
-- 사진 자동 정리 주기: quarter(분기 끝나면) / month(달이 끝나면) / off(안 함). 기록(숫자)은 지우지 않아요.
alter table public.settings add column if not exists photo_cycle text not null default 'quarter' check (photo_cycle in ('quarter', 'month', 'off'));
-- 가입 코드는 무작위 8자리로 시작합니다. 앱의 [설정] 탭에서 바꿀 수 있어요.
insert into public.settings (join_code)
values (upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8)))
on conflict (id) do nothing;

-- ---------- 소속원 ----------
create table if not exists public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  username   text not null unique check (username ~ '^[a-z0-9_]{3,20}$'),
  name       text not null check (char_length(name) between 1 and 20),
  role       text not null default 'member' check (role in ('member', 'admin')),
  created_at timestamptz not null default now()
);

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

-- ---------- 가입 시 가입코드·정원 검사 + 프로필 생성 ----------
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  s public.settings;
  v_user text := lower(btrim(coalesce(new.raw_user_meta_data->>'username', '')));
  v_name text := btrim(coalesce(new.raw_user_meta_data->>'name', ''));
  v_code text := btrim(coalesce(new.raw_user_meta_data->>'code', ''));
begin
  select * into s from public.settings where id = 1 for update;   -- 동시 가입 줄세우기
  if not s.reg_open then raise exception '지금은 가입이 닫혀 있어요'; end if;
  if lower(v_code) <> lower(s.join_code) then raise exception '가입 코드가 맞지 않아요'; end if;
  if (select count(*) from public.profiles where role = 'member') >= s.max_members then
    raise exception '정원이 다 찼어요';
  end if;
  insert into public.profiles (id, username, name) values (new.id, v_user, v_name);
  -- 가입 코드는 사용자 정보에 남기지 않음
  update auth.users set raw_user_meta_data = raw_user_meta_data - 'code' where id = new.id;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- 런닝 기록 ----------
create table if not exists public.runs (
  id         bigint generated always as identity primary key,
  user_id    uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  date       date not null,
  start_time text not null check (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  end_time   text not null check (end_time   ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  sec        int  not null default 0,
  km         numeric(6,2) not null check (km >= 0.1 and km <= 200),
  photos     text[] not null default '{}' check (cardinality(photos) <= 3),   -- 증빙 사진 1~3장 (기간 정리 후엔 비어 있을 수 있음)
  verified   boolean not null default false,
  created_at timestamptz not null default now(),
  check (start_time <> end_time),
  unique (user_id, date, start_time, end_time)
);
-- (이미 v1 로 설치했다면) 사진 1장 → 최대 3장 구조로 옮김. 여러 번 실행해도 안전함.
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'runs' and column_name = 'photo_path') then
    alter table public.runs add column if not exists photos text[] not null default '{}' check (cardinality(photos) <= 3);
    update public.runs set photos = array[photo_path] where photos = '{}' and photo_path is not null;
    drop policy if exists runs_insert on public.runs;
    drop policy if exists photos_delete on storage.objects;
    alter table public.runs drop column photo_path;
  end if;
end $$;

create index if not exists runs_date on public.runs (date);
create index if not exists runs_user_date on public.runs (user_id, date desc);
create index if not exists runs_pending   on public.runs (created_at desc) where not verified;

create or replace function public.runs_prepare() returns trigger
language plpgsql as $$
declare today_kst date := (now() at time zone 'Asia/Seoul')::date;
begin
  new.sec := (((substr(new.end_time, 1, 2)::int * 60 + substr(new.end_time, 4, 2)::int)
             - (substr(new.start_time, 1, 2)::int * 60 + substr(new.start_time, 4, 2)::int) + 1440) % 1440) * 60;
  if new.date > today_kst or new.date < today_kst - 366 then
    raise exception '날짜가 올바르지 않아요 (오늘 이전 1년 이내만 가능)';
  end if;
  return new;
end $$;
drop trigger if exists runs_prepare on public.runs;
create trigger runs_prepare before insert on public.runs
  for each row execute function public.runs_prepare();

-- ---------- 권한 (RLS) ----------
alter table public.settings enable row level security;
alter table public.profiles enable row level security;
alter table public.runs     enable row level security;

revoke all on public.settings, public.profiles, public.runs from anon;
grant select, insert, update, delete on public.settings, public.profiles, public.runs to authenticated;

drop policy if exists settings_admin on public.settings;
create policy settings_admin on public.settings for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());

drop policy if exists runs_select on public.runs;
create policy runs_select on public.runs for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- 사진 1~3장이고 모두 본인 폴더(내 id/...)의 파일이어야 함
create or replace function public.photos_ok(p text[]) returns boolean
language sql stable set search_path = public as $$
  select coalesce(cardinality(p), 0) between 1 and 3
     and not exists (select 1 from unnest(p) x where coalesce(x not like auth.uid()::text || '/%', true));
$$;

drop policy if exists runs_insert on public.runs;
create policy runs_insert on public.runs for insert to authenticated
  with check (user_id = auth.uid() and verified = false and public.photos_ok(photos));

drop policy if exists runs_delete on public.runs;
create policy runs_delete on public.runs for delete to authenticated
  using ((user_id = auth.uid() and not verified) or public.is_admin());

drop policy if exists runs_update on public.runs;
create policy runs_update on public.runs for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ---------- 사진 저장소 (비공개) ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 1048576, array['image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = 1048576, allowed_mime_types = array['image/jpeg'];

drop policy if exists photos_insert on storage.objects;
create policy photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists photos_select on storage.objects;
create policy photos_select on storage.objects for select to authenticated
  using (bucket_id = 'photos' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));

-- 본인 사진은 '확인 전' 기록 것만 지울 수 있어요 (확인된 증빙은 관리자만 삭제)
drop policy if exists photos_delete on storage.objects;
create policy photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and (
    public.is_admin()
    or ((storage.foldername(name))[1] = auth.uid()::text
        and not exists (select 1 from public.runs r where name = any(r.photos) and r.verified))
  ));

-- ---------- 함수 ----------
-- 로그인 전 화면에서 가입 가능 여부만 알려줌 (가입 코드는 알려주지 않음)
create or replace function public.join_open() returns text
language sql stable security definer set search_path = public as $$
  select case when not s.reg_open then 'closed'
              when (select count(*) from public.profiles where role = 'member') >= s.max_members then 'full'
              else 'ok' end
  from public.settings s where s.id = 1;
$$;

-- 서버가 일시정지되지 않도록 주기적으로 부르는 함수
create or replace function public.ping() returns timestamptz
language sql stable as $$ select now(); $$;

create or replace function public.admin_summary(p_since date)
returns table (id uuid, name text, username text, n bigint, sec bigint, km numeric, last_date date, unverified bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  return query
    select p.id, p.name, p.username,
           count(r.id), coalesce(sum(r.sec), 0)::bigint, coalesce(sum(r.km), 0),
           max(r.date), count(r.id) filter (where not r.verified)
    from public.profiles p
    left join public.runs r on r.user_id = p.id and r.date >= p_since
    where p.role = 'member'
    group by p.id
    order by coalesce(sum(r.km), 0) desc, coalesce(sum(r.sec), 0) desc, p.name;
end $$;

-- 3개월(분기)별 기록·사진 수: 설정 탭의 '데이터 보관' 에서 씀
create or replace function public.admin_archive_stats()
returns table (q_start date, n_runs bigint, n_photos bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  return query
    select date_trunc('quarter', r.date)::date, count(*), coalesce(sum(cardinality(r.photos)), 0)::bigint
    from public.runs r group by 1 order by 1;
end $$;

-- 자동 정리 대상: 확인이 끝났고 정리 기준일 이전이며 사진이 남은 기록 (200건씩)
create or replace function public.admin_photo_candidates(p_before date)
returns table (id bigint, photos text[])
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  return query
    select r.id, r.photos from public.runs r
    where r.verified and r.date < p_before and cardinality(r.photos) > 0
    order by r.id limit 200;
end $$;

create or replace function public.admin_reset_password(p_id uuid, p_pw text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  if char_length(coalesce(p_pw, '')) < 6 or char_length(p_pw) > 72 then raise exception '비밀번호는 6자 이상이에요'; end if;
  if not exists (select 1 from public.profiles where id = p_id and role = 'member') then raise exception '소속원이 아니에요'; end if;
  update auth.users set encrypted_password = extensions.crypt(p_pw, extensions.gen_salt('bf')), updated_at = now() where id = p_id;
  delete from auth.sessions where user_id = p_id;
end $$;

create or replace function public.admin_delete_user(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  if not exists (select 1 from public.profiles where id = p_id and role = 'member') then raise exception '소속원이 아니에요'; end if;
  delete from auth.users where id = p_id;     -- 프로필·기록은 함께 삭제됨
end $$;

revoke all on function public.join_open(), public.ping(), public.is_admin(),
  public.admin_summary(date), public.admin_archive_stats(), public.photos_ok(text[]), public.admin_photo_candidates(date),
  public.admin_reset_password(uuid, text), public.admin_delete_user(uuid) from public, anon;
grant execute on function public.join_open(), public.ping() to anon, authenticated;
grant execute on function public.is_admin(), public.admin_summary(date), public.admin_archive_stats(), public.photos_ok(text[]), public.admin_photo_candidates(date),
  public.admin_reset_password(uuid, text), public.admin_delete_user(uuid) to authenticated;

-- ============================================================
-- 설정 끝. 관리자 지정은 README의 [관리자 지정] SQL을 따로 실행하세요.
-- ============================================================
