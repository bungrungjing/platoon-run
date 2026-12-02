-- 소대장님 계정을 관리자로 지정합니다.
-- 1) 앱에서 소대장님이 먼저 평소처럼 가입합니다 (아이디 예: platoon_cmd)
-- 2) 아래 'platoon_cmd' 를 실제 아이디로 바꿔 SQL Editor 에서 실행합니다.
update public.profiles set role = 'admin' where username = 'platoon_cmd';
select username, name, role from public.profiles where role = 'admin';
