-- Applied to Supabase as migration "anniversary_theme_module".
create table if not exists public.anniversary_theme_settings (
  id smallint primary key default 1 check (id = 1),
  opens_at timestamptz,
  closes_at timestamptz,
  regional_deadline timestamptz,
  department_deadline timestamptz,
  review_deadline timestamptz,
  manually_closed boolean not null default false,
  updated_by uuid references public.user_profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.anniversary_theme_settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.anniversary_themes (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.user_profiles(id) on delete restrict,
  category text not null check (category in ('district','regional_hr','regional_manager','department')),
  region_location_id uuid references public.geofence_locations(id) on delete restrict,
  region_scope_id text,
  department_id uuid references public.departments(id) on delete restrict,
  title text not null check (char_length(title) between 5 and 150),
  description text not null default '' check (char_length(description) <= 1500),
  status text not null default 'draft' check (status in ('draft','submitted','shortlisted','forwarded','recommended','final')),
  submitted_at timestamptz,
  shortlisted_by uuid,
  shortlisted_at timestamptz,
  approved_by uuid,
  approved_at timestamptz,
  recommended_by uuid,
  recommended_at timestamptz,
  final_by uuid,
  final_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint anniversary_theme_owner_scope check (
    (category = 'department' and department_id is not null) or
    (category <> 'department' and region_location_id is not null and region_scope_id is not null)
  )
);
create unique index if not exists anniversary_one_department_submission on public.anniversary_themes (department_id) where category = 'department' and status = 'forwarded';
create unique index if not exists anniversary_department_draft_per_author on public.anniversary_themes (department_id, author_id) where category = 'department' and status = 'draft';
create unique index if not exists anniversary_one_final_theme on public.anniversary_themes ((true)) where status = 'final';
create index if not exists anniversary_themes_region_idx on public.anniversary_themes (region_scope_id, status);
create index if not exists anniversary_themes_author_idx on public.anniversary_themes (author_id);

create table if not exists public.anniversary_region_votes (
  region_scope_id text not null,
  voter_id uuid not null references public.user_profiles(id) on delete restrict,
  theme_id uuid not null references public.anniversary_themes(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (region_scope_id, voter_id)
);
create index if not exists anniversary_region_votes_theme_idx on public.anniversary_region_votes (region_scope_id, theme_id);

alter table public.anniversary_theme_settings enable row level security;
alter table public.anniversary_themes enable row level security;
alter table public.anniversary_region_votes enable row level security;
revoke all on public.anniversary_theme_settings from anon, authenticated;
revoke all on public.anniversary_themes from anon, authenticated;
revoke all on public.anniversary_region_votes from anon, authenticated;
grant select, insert, update, delete on public.anniversary_theme_settings to service_role;
grant select, insert, update, delete on public.anniversary_themes to service_role;
grant select, insert, update, delete on public.anniversary_region_votes to service_role;

create or replace function public.anniversary_shortlist_region(p_region text, p_ids uuid[], p_actor uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('anniversary:' || p_region::text, 0));
  if coalesce(array_length(p_ids, 1), 0) <> 3 or (select count(distinct x) from unnest(p_ids) as x) <> 3 then
    raise exception 'ANNIVERSARY_EXACTLY_THREE';
  end if;
  if exists (select 1 from public.anniversary_themes where region_scope_id = p_region and category <> 'department' and status in ('forwarded','recommended','final')) then
    raise exception 'ANNIVERSARY_REGION_FORWARDED';
  end if;
  if exists (select 1 from public.anniversary_themes where region_scope_id = p_region and status = 'shortlisted' and approved_at is not null) then
    raise exception 'ANNIVERSARY_SHORTLIST_LOCKED';
  end if;
  if (select count(*) from public.anniversary_themes where id = any(p_ids) and region_scope_id = p_region and category <> 'department' and status in ('submitted','shortlisted')) <> 3 then
    raise exception 'ANNIVERSARY_INVALID_SELECTION';
  end if;
  update public.anniversary_themes set status = 'submitted', shortlisted_by = null, shortlisted_at = null, updated_at = now()
    where region_scope_id = p_region and category <> 'department' and status = 'shortlisted';
  update public.anniversary_themes set status = 'shortlisted', shortlisted_by = p_actor, shortlisted_at = now(), updated_at = now()
    where id = any(p_ids);
end $$;

create or replace function public.anniversary_decide_region(p_region text, p_ids uuid[], p_actor uuid, p_approve boolean)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('anniversary:' || p_region::text, 0));
  if (select count(*) from public.anniversary_themes where region_scope_id = p_region and category <> 'department' and status = 'shortlisted') <> 3
     or (select count(*) from public.anniversary_themes where id = any(p_ids) and region_scope_id = p_region and status = 'shortlisted') <> 3 then
    raise exception 'ANNIVERSARY_SHORTLIST_CHANGED';
  end if;
  if p_approve then
    update public.anniversary_themes set status = 'forwarded', approved_by = p_actor, approved_at = now(), updated_at = now()
      where id = any(p_ids);
  else
    update public.anniversary_themes set status = 'submitted', shortlisted_by = null, shortlisted_at = null, updated_at = now()
      where id = any(p_ids);
  end if;
end $$;

revoke all on function public.anniversary_shortlist_region(text, uuid[], uuid) from public, anon, authenticated;
revoke all on function public.anniversary_decide_region(text, uuid[], uuid, boolean) from public, anon, authenticated;
grant execute on function public.anniversary_shortlist_region(text, uuid[], uuid) to service_role;
grant execute on function public.anniversary_decide_region(text, uuid[], uuid, boolean) to service_role;
