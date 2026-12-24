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
