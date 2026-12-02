-- NEXORA 클라이언트 오류 로그 (개인정보 최소화) — 2026-12-02
-- 적용: Supabase Dashboard > SQL Editor 에서 이 파일 전체를 실행합니다.
-- 원칙
--   · 익명 방문자는 INSERT만 할 수 있습니다(조회 불가).
--   · 조회·해결 표시는 profiles.role='admin' 계정만 할 수 있습니다(RLS + is_admin()).
--   · 저장 필드는 발생 시각, 화면 주소(검색어·대학명 값은 자리표시자), 오류 유형, 300자 이하 요약,
--     앱 버전, 화면 크기, 브라우저 종류뿐입니다. IP·이메일·이름·성적·검색어는 컬럼 자체가 없습니다.

create table if not exists public.client_error_logs (
  id           bigint generated always as identity primary key,
  created_at   timestamptz not null default now(),
  route        text not null default '',
  kind         text not null default 'error',
  message      text not null default '',
  app_version  text not null default '',
  viewport     text not null default '',
  ua_family    text not null default '',
  resolved     boolean not null default false,
  resolved_at  timestamptz,
  note         text not null default '',
  constraint client_error_logs_route_len check (char_length(route) <= 120),
  constraint client_error_logs_msg_len   check (char_length(message) <= 300),
  constraint client_error_logs_kind_chk  check (kind in ('error','promise','data','ui','feedback'))
);

create index if not exists client_error_logs_created_idx on public.client_error_logs (created_at desc);
create index if not exists client_error_logs_open_idx on public.client_error_logs (resolved) where resolved = false;

alter table public.client_error_logs enable row level security;

drop policy if exists client_error_logs_anon_insert on public.client_error_logs;
create policy client_error_logs_anon_insert on public.client_error_logs
  for insert to anon, authenticated
  with check (resolved = false and char_length(message) <= 300 and char_length(route) <= 120);

drop policy if exists client_error_logs_admin_read on public.client_error_logs;
create policy client_error_logs_admin_read on public.client_error_logs
  for select to authenticated using (public.is_admin());

drop policy if exists client_error_logs_admin_update on public.client_error_logs;
create policy client_error_logs_admin_update on public.client_error_logs
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on public.client_error_logs from anon;
grant insert on public.client_error_logs to anon, authenticated;
grant select, update on public.client_error_logs to authenticated;
revoke delete on public.client_error_logs from anon, authenticated;

-- 오래된 로그 자동 정리(90일). 무료 플랜 저장 공간을 지키기 위한 함수입니다.
create or replace function public.prune_client_error_logs()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare n integer;
begin
  delete from public.client_error_logs where created_at < now() - interval '90 days';
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function public.prune_client_error_logs() from public, anon, authenticated;
grant execute on function public.prune_client_error_logs() to service_role;
