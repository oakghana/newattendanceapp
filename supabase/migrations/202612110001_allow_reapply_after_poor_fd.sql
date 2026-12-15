-- A poor-FD denial (status fd_rejected) is not an active application, so the
-- staff member may apply for the same loan type again in the same year.
-- Approved and pending requests remain in the one-active-per-type-per-year rule.

DROP INDEX IF EXISTS public.loan_requests_one_active_type_per_year_idx;

CREATE UNIQUE INDEX loan_requests_one_active_type_per_year_idx
  ON public.loan_requests USING btree (
    user_id,
    loan_type_key,
    (EXTRACT(year FROM (created_at AT TIME ZONE 'UTC'::text)))
  )
  WHERE ((status)::text <> ALL (ARRAY[
    'hod_rejected'::character varying,
    'rejected_fd'::character varying,
    'fd_rejected'::character varying,
    'committee_rejected'::character varying,
    'director_rejected'::character varying
  ]::text[]));
