-- One official departmental theme; regional submissions remain open to all eligible contributors.
-- Regional HR shortlists three, the Regional Manager approves them, and District Officers vote for one finalist.

alter table public.anniversary_themes
  add column if not exists region_scope_id text;

update public.anniversary_themes
set region_scope_id = 'office:' || region_location_id::text
where category <> 'department' and region_scope_id is null and region_location_id is not null;

alter table public.anniversary_themes
  drop constraint if exists anniversary_theme_region_scope_required;
alter table public.anniversary_themes
  add constraint anniversary_theme_region_scope_required
  check (category = 'department' or region_scope_id is not null);

-- Replace the earlier one-row-per-department restriction: departments may submit several candidates,
-- but can forward exactly one official theme. Each HOD may keep one draft.
drop index if exists public.anniversary_one_department_theme;
create unique index if not exists anniversary_one_department_submission
  on public.anniversary_themes (department_id)
  where category = 'department' and status = 'forwarded';
create unique index if not exists anniversary_department_draft_per_author
  on public.anniversary_themes (department_id, author_id)
  where category = 'department' and status = 'draft';

-- There is intentionally no one-RM-per-region constraint: every eligible RM and District Officer
-- may submit themes. The region chooses exactly three, then District Officers vote for one.
drop index if exists public.anniversary_one_rm_submission_per_region;
drop index if exists public.anniversary_rm_draft_per_region_and_author;
drop index if exists public.anniversary_themes_region_idx;
create index if not exists anniversary_themes_region_scope_idx
  on public.anniversary_themes (region_scope_id, status);
create index if not exists anniversary_themes_department_status_idx
  on public.anniversary_themes (department_id, status)
  where category = 'department';

create table if not exists public.anniversary_region_votes (
  region_scope_id text not null,
  voter_id uuid not null references public.user_profiles(id) on delete restrict,
  theme_id uuid not null references public.anniversary_themes(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (region_scope_id, voter_id)
);
create index if not exists anniversary_region_votes_theme_idx
  on public.anniversary_region_votes (region_scope_id, theme_id);
alter table public.anniversary_region_votes enable row level security;
revoke all on public.anniversary_region_votes from public, anon, authenticated;
grant select, insert, update, delete on public.anniversary_region_votes to service_role;

drop function if exists public.anniversary_shortlist_region(uuid, uuid[], uuid);
drop function if exists public.anniversary_decide_region(uuid, uuid[], uuid, boolean);
drop function if exists public.anniversary_finalize_region_vote(text, integer, boolean, uuid);

create or replace function public.anniversary_shortlist_region(p_region text, p_ids uuid[], p_actor uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('anniversary:' || p_region, 0));
  if coalesce(array_length(p_ids, 1), 0) <> 3
     or (select count(distinct x) from unnest(p_ids) as x) <> 3 then
    raise exception 'ANNIVERSARY_EXACTLY_THREE';
  end if;
  if exists (
    select 1 from public.anniversary_themes
    where region_scope_id = p_region and category <> 'department'
      and status in ('forwarded','recommended','final')
  ) then
    raise exception 'ANNIVERSARY_REGION_FORWARDED';
  end if;
  if exists (
    select 1 from public.anniversary_themes
    where region_scope_id = p_region and status = 'shortlisted' and approved_at is not null
  ) then
    raise exception 'ANNIVERSARY_SHORTLIST_LOCKED';
  end if;
  if (
    select count(*) from public.anniversary_themes
    where id = any(p_ids) and region_scope_id = p_region
      and category <> 'department' and status in ('submitted','shortlisted')
  ) <> 3 then
    raise exception 'ANNIVERSARY_INVALID_SELECTION';
  end if;
  update public.anniversary_themes
  set status = 'submitted', shortlisted_by = null, shortlisted_at = null,
      approved_by = null, approved_at = null, updated_at = now()
  where region_scope_id = p_region and category <> 'department' and status = 'shortlisted';
  update public.anniversary_themes
  set status = 'shortlisted', shortlisted_by = p_actor, shortlisted_at = now(), updated_at = now()
  where id = any(p_ids);
end $$;

create or replace function public.anniversary_decide_region(p_region text, p_ids uuid[], p_actor uuid, p_approve boolean)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('anniversary:' || p_region, 0));
  if (
    select count(*) from public.anniversary_themes
    where region_scope_id = p_region and category <> 'department' and status = 'shortlisted'
  ) <> 3 or (
    select count(*) from public.anniversary_themes
    where id = any(p_ids) and region_scope_id = p_region
      and category <> 'department' and status = 'shortlisted'
  ) <> 3 then
    raise exception 'ANNIVERSARY_SHORTLIST_CHANGED';
  end if;
  if p_approve then
    update public.anniversary_themes
    set approved_by = p_actor, approved_at = now(), updated_at = now()
    where id = any(p_ids);
  else
    update public.anniversary_themes
    set status = 'submitted', shortlisted_by = null, shortlisted_at = null,
        approved_by = null, approved_at = null, updated_at = now()
    where id = any(p_ids);
  end if;
end $$;

create or replace function public.anniversary_finalize_region_vote(
  p_region_scope text,
  p_required_voters integer,
  p_deadline_passed boolean,
  p_actor uuid
)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_existing uuid;
  v_winner uuid;
  v_vote_count integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('anniversary:' || p_region_scope, 0));

  select id into v_existing from public.anniversary_themes
  where region_scope_id = p_region_scope and category <> 'department'
    and status = 'forwarded'
  order by updated_at desc limit 1;
  if v_existing is not null then
    return v_existing;
  end if;

  if (
    select count(*) from public.anniversary_themes
    where region_scope_id = p_region_scope and category <> 'department'
      and status = 'shortlisted' and approved_at is not null
  ) <> 3 then
    raise exception 'ANNIVERSARY_SHORTLIST_NOT_APPROVED';
  end if;

  select count(*) into v_vote_count from public.anniversary_region_votes
  where region_scope_id = p_region_scope
    and theme_id in (
      select id from public.anniversary_themes
      where region_scope_id = p_region_scope and category <> 'department'
        and status = 'shortlisted' and approved_at is not null
    );
  if v_vote_count = 0 then
    raise exception 'ANNIVERSARY_NO_VOTES';
  end if;
  if v_vote_count < greatest(coalesce(p_required_voters, 0), 0) and not coalesce(p_deadline_passed, false) then
    raise exception 'ANNIVERSARY_VOTING_OPEN';
  end if;

  select t.id into v_winner
  from public.anniversary_themes t
  join public.anniversary_region_votes v on v.theme_id = t.id and v.region_scope_id = p_region_scope
  where t.region_scope_id = p_region_scope and t.category <> 'department'
    and t.status = 'shortlisted' and t.approved_at is not null
  group by t.id, t.submitted_at
  order by count(*) desc, t.submitted_at asc, t.id asc
  limit 1;
  if v_winner is null then
    raise exception 'ANNIVERSARY_NO_VOTES';
  end if;

  update public.anniversary_themes
  set status = 'forwarded', updated_at = now()
  where id = v_winner and region_scope_id = p_region_scope and status = 'shortlisted';
  return v_winner;
end $$;

revoke all on function public.anniversary_shortlist_region(text, uuid[], uuid) from public, anon, authenticated;
revoke all on function public.anniversary_decide_region(text, uuid[], uuid, boolean) from public, anon, authenticated;
revoke all on function public.anniversary_finalize_region_vote(text, integer, boolean, uuid) from public, anon, authenticated;
grant execute on function public.anniversary_shortlist_region(text, uuid[], uuid) to service_role;
grant execute on function public.anniversary_decide_region(text, uuid[], uuid, boolean) to service_role;
grant execute on function public.anniversary_finalize_region_vote(text, integer, boolean, uuid) to service_role;
