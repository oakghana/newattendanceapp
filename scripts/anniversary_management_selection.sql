-- Regional Managers send their approved top three to QCC Management. QCC Management may
-- recommend one regional nominee to COCOBOD, and the COCOBOD Anniversary Committee decides the winner.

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
    set status = 'forwarded', approved_by = p_actor, approved_at = now(), updated_at = now()
    where id = any(p_ids);
  else
    update public.anniversary_themes
    set status = 'submitted', shortlisted_by = null, shortlisted_at = null,
        approved_by = null, approved_at = null, updated_at = now()
    where id = any(p_ids);
  end if;
end $$;

create unique index if not exists anniversary_one_management_pick_per_region
  on public.anniversary_themes (region_scope_id)
  where category <> 'department' and status in ('recommended','final');

alter table public.user_profiles drop constraint if exists user_profiles_role_check;
alter table public.user_profiles add constraint user_profiles_role_check check (
  role in (
    'admin','administrator','super_admin','god','it-admin','it_admin','department_head','head_of_department',
    'regional_manager','regional_manager_office','regionalmanager','nsp','intern','contract','staff','audit_staff',
    'accounts','accounts_executive','loan_office','hr_office','hr','hr_executive','hr_executive_officer',
    'hr_leave_office','hr_records','hr_loan_office','hr_manager','hr_director','regional_hr','regional_hr_office',
    'regional_hr_officer','regional_hr_leave_office','regional_leave_office','regional_leave_hr','director_hr',
    'manager_hr','research_manager','deputy_research_manager','research_deputy_manager','deputy_manager_research',
    'loan_committee','committee','chief_driver','district_officer','driver','managing_director',
    'transport_manager','leave_loan_officer','secretary','anniversary_secretariat','anniv_secretariat','anniversary_committee'
  )
);

insert into public.departments (name, code)
select 'Training School', 'TS'
where not exists (
  select 1 from public.departments where lower(name) = 'training school' or code = 'TS'
);

-- The previously provisioned ballot table is retained but unused; no application route reads or writes it.
