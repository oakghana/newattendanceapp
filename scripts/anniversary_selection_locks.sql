-- Keeps a choice locked after the Secretariat recommends it, stops an approved shortlist from being
-- reopened once voting has started, and adds Training School as a unit that submits one theme.

drop index if exists public.anniversary_one_department_submission;
create unique index anniversary_one_department_submission
  on public.anniversary_themes (department_id)
  where category = 'department' and status in ('forwarded','recommended','final');

create or replace function public.anniversary_decide_region(p_region text, p_ids uuid[], p_actor uuid, p_approve boolean)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('anniversary:' || p_region, 0));
  if exists (
    select 1 from public.anniversary_themes
    where region_scope_id = p_region and status = 'shortlisted' and approved_at is not null
  ) then
    raise exception 'ANNIVERSARY_SHORTLIST_LOCKED';
  end if;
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
    and status in ('forwarded','recommended','final')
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

  select count(*) into v_vote_count
  from public.anniversary_region_votes v
  join public.anniversary_themes t on t.id = v.theme_id
  where v.region_scope_id = p_region_scope and t.status = 'shortlisted' and t.approved_at is not null;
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

  update public.anniversary_themes
  set status = 'forwarded', updated_at = now()
  where id = v_winner and region_scope_id = p_region_scope and status = 'shortlisted';
  return v_winner;
end $$;

insert into public.departments (name, code)
select 'Training School', 'TS'
where not exists (
  select 1 from public.departments where lower(name) = 'training school' or code = 'TS'
);
