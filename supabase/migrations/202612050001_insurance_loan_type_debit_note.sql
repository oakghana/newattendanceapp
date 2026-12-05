-- Insurance Loan: the applicant enters the amount, backed by an insurance debit note.
-- Loan Office verifies the debit note amount matches the entered amount before HOD endorsement.

ALTER TABLE public.loan_requests
  ADD COLUMN IF NOT EXISTS debit_note_amount numeric(14, 2),
  ADD COLUMN IF NOT EXISTS debit_note_verified_by uuid,
  ADD COLUMN IF NOT EXISTS debit_note_verified_at timestamptz;

INSERT INTO public.loan_types (loan_key, loan_label, category, fixed_amount, max_amount, requires_committee, requires_fd_check, is_active, sort_order)
SELECT 'insurance_loan', 'Insurance Loan', 'insurance', 0, 0, false, false, true, 15
WHERE NOT EXISTS (SELECT 1 FROM public.loan_types WHERE loan_key = 'insurance_loan');

NOTIFY pgrst, 'reload schema';
