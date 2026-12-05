-- E-circular approval workflow
-- Circulars posted by non-admin publishers (e.g. HR Records) wait in
-- 'pending_approval' until an Admin approves or rejects them. Existing rows
-- default to 'approved' so circulars already visible to staff are unaffected.

ALTER TABLE public.e_circulars
  ADD COLUMN IF NOT EXISTS approval_status text NOT NULL DEFAULT 'approved'
    CHECK (approval_status IN ('pending_approval', 'approved', 'rejected')),
  ADD COLUMN IF NOT EXISTS submitted_by uuid,
  ADD COLUMN IF NOT EXISTS submitted_at timestamptz,
  ADD COLUMN IF NOT EXISTS approved_by uuid,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz;

CREATE INDEX IF NOT EXISTS e_circulars_approval_status_idx
  ON public.e_circulars (approval_status);
