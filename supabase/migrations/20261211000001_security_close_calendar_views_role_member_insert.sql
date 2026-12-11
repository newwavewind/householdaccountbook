-- 12-11 운영에 적용함(apply_migration security_close_calendar_views_role_member_insert). 되돌리기: ~/bomgichul-work/cs-fix/hab-db-1211/rollback.sql
-- ① RLS 를 비켜 가는 별칭 뷰(앱은 쓰지 않음) 제거 — 20260518000001 이 만들던 뷰
drop view if exists public.calendar_memos;
drop view if exists public.calendar_ddays;
drop view if exists public.calendar_stickers;

-- ② profiles.role 을 사용자가 바꾸지 못하게
revoke update, insert on public.profiles from anon, authenticated;
grant update (nickname, display_name, avatar_url, updated_at, community_grade) on public.profiles to authenticated;
grant insert (id, nickname, display_name, avatar_url, updated_at) on public.profiles to authenticated;

-- ③ 가구·가구원 직접 추가 막기(가입·만들기는 security definer RPC)
drop policy if exists household_members_insert on public.household_members;
drop policy if exists households_insert_owner on public.households;
