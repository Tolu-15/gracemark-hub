BEGIN;
SET LOCAL lock_timeout = '5s';

-- Keep the raw register and the summary rebuild on the same set of marks.
LOCK TABLE public.attendance_records IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.academic_terms IN SHARE MODE;

-- All app writes use the service role. Keep existing read policies and prevent
-- clients from bypassing the register's date, term, or concurrency checks.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON
  public.attendance_records, public.attendance_summaries FROM PUBLIC, anon, authenticated;

ALTER TABLE public.attendance_records
  ALTER COLUMN am_present DROP DEFAULT,
  ALTER COLUMN am_present DROP NOT NULL,
  ALTER COLUMN pm_present DROP DEFAULT,
  ALTER COLUMN pm_present DROP NOT NULL,
  ADD CONSTRAINT attendance_records_has_mark CHECK (am_present IS NOT NULL OR pm_present IS NOT NULL);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.attendance_records'::regclass AND conname = 'attendance_records_weekday'
  ) THEN
    ALTER TABLE public.attendance_records
      ADD CONSTRAINT attendance_records_weekday
      CHECK (extract(isodow FROM date) BETWEEN 1 AND 5) NOT VALID;
  END IF;
END $$;

ALTER TABLE public.attendance_summaries
  ADD COLUMN register_backed boolean NOT NULL DEFAULT false,
  ADD COLUMN register_opened_baseline integer,
  ADD COLUMN manual_times_opened integer,
  ADD COLUMN manual_times_present integer,
  ADD CONSTRAINT attendance_summaries_manual_pair
    CHECK ((manual_times_opened IS NULL) = (manual_times_present IS NULL));

CREATE OR REPLACE FUNCTION public.prevent_attendance_reassignment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF (NEW.enrollment_id, NEW.term) IS DISTINCT FROM (OLD.enrollment_id, OLD.term) THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'Attendance date already belongs to a different enrollment or term.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.prevent_attendance_reassignment() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER attendance_records_prevent_reassignment
BEFORE UPDATE OF enrollment_id, term ON public.attendance_records
FOR EACH ROW EXECUTE FUNCTION public.prevent_attendance_reassignment();

CREATE OR REPLACE FUNCTION public.enforce_term_attendance_days()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  days integer;
BEGIN
  SELECT CASE WHEN t.school_days_managed THEN t.school_days END INTO days
  FROM public.academic_terms t
  JOIN public.student_enrollments e ON e.academic_session_id = t.academic_session_id
  WHERE e.id = NEW.enrollment_id AND t.term_code = NEW.term
  FOR SHARE OF t;

  IF days IS NOT NULL THEN
    IF greatest(NEW.times_present, NEW.manual_times_present) > days THEN
      RAISE EXCEPTION USING ERRCODE = '23514',
        MESSAGE = 'Recorded attendance exceeds the configured term sessions. Increase the sessions opened in Academic Setup.';
    END IF;
    NEW.times_opened := days;
    NEW.times_absent := days - NEW.times_present;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_term_attendance_days() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_term_attendance_days ON public.attendance_summaries;
CREATE TRIGGER enforce_term_attendance_days
BEFORE INSERT OR UPDATE ON public.attendance_summaries
FOR EACH ROW EXECUTE FUNCTION public.enforce_term_attendance_days();

CREATE OR REPLACE FUNCTION public.sync_attendance_summary()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_enrollment_id uuid := coalesce(NEW.enrollment_id, OLD.enrollment_id);
  v_term public.term_code_enum := coalesce(NEW.term, OLD.term);
  v_session_id uuid;
  v_managed boolean;
  v_term_opened integer;
  v_recorded integer;
  v_present integer;
  v_opened integer;
  v_summary public.attendance_summaries%ROWTYPE;
  v_manual_opened integer;
  v_manual_present integer;
BEGIN
  SELECT academic_session_id INTO v_session_id
  FROM public.student_enrollments WHERE id = v_enrollment_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT count(am_present) + count(pm_present),
         count(*) FILTER (WHERE am_present) + count(*) FILTER (WHERE pm_present)
    INTO v_recorded, v_present
  FROM public.attendance_records
  WHERE enrollment_id = v_enrollment_id AND term = v_term
    AND extract(isodow FROM date) BETWEEN 1 AND 5;

  SELECT school_days_managed, school_days INTO v_managed, v_term_opened
  FROM public.academic_terms WHERE academic_session_id = v_session_id AND term_code = v_term
  FOR SHARE;

  SELECT * INTO v_summary FROM public.attendance_summaries
  WHERE enrollment_id = v_enrollment_id AND term = v_term;

  IF v_recorded = 0 THEN
    IF v_summary.register_backed THEN
      IF v_summary.manual_times_present IS NULL THEN
        DELETE FROM public.attendance_summaries WHERE enrollment_id = v_enrollment_id AND term = v_term;
      ELSE
        UPDATE public.attendance_summaries
        SET times_opened = v_summary.manual_times_opened,
            times_present = v_summary.manual_times_present,
            times_absent = greatest(0, v_summary.manual_times_opened - v_summary.manual_times_present),
            register_backed = false,
            register_opened_baseline = NULL,
            manual_times_opened = NULL,
            manual_times_present = NULL,
            updated_at = now()
        WHERE enrollment_id = v_enrollment_id AND term = v_term;
      END IF;
    END IF;
    RETURN NULL;
  END IF;

  IF v_summary.register_backed THEN
    v_manual_opened := v_summary.manual_times_opened;
    v_manual_present := v_summary.manual_times_present;
  ELSE
    v_manual_opened := v_summary.times_opened;
    v_manual_present := v_summary.times_present;
  END IF;

  v_opened := CASE WHEN v_managed THEN v_term_opened
    ELSE greatest(v_recorded, coalesce(v_manual_opened, v_summary.register_opened_baseline, nullif(v_term_opened, 0))) END;

  INSERT INTO public.attendance_summaries
    (enrollment_id, term, times_opened, times_present, times_absent, register_backed, manual_times_opened, manual_times_present)
  VALUES (v_enrollment_id, v_term, v_opened, v_present, greatest(0, v_opened - v_present), true, v_manual_opened, v_manual_present)
  ON CONFLICT (enrollment_id, term) DO UPDATE
  SET times_opened = EXCLUDED.times_opened,
      times_present = EXCLUDED.times_present,
      times_absent = EXCLUDED.times_absent,
      register_backed = EXCLUDED.register_backed,
      manual_times_opened = EXCLUDED.manual_times_opened,
      manual_times_present = EXCLUDED.manual_times_present,
      updated_at = now();
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.sync_attendance_summary() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_sync_attendance_summary ON public.attendance_records;
CREATE TRIGGER trg_sync_attendance_summary
AFTER INSERT OR UPDATE OR DELETE ON public.attendance_records
FOR EACH ROW EXECUTE FUNCTION public.sync_attendance_summary();

-- Existing rows with raw marks were already register-backed. Summary-only rows
-- retain their totals. Preserve historical per-student opened totals for
-- unmanaged registers. Weekend-only cache entries have no valid attendance.
WITH totals AS (
  SELECT r.enrollment_id, r.term,
         count(r.am_present) FILTER (WHERE extract(isodow FROM r.date) BETWEEN 1 AND 5)
         + count(r.pm_present) FILTER (WHERE extract(isodow FROM r.date) BETWEEN 1 AND 5) AS recorded,
         count(*) FILTER (WHERE r.am_present AND extract(isodow FROM r.date) BETWEEN 1 AND 5)
         + count(*) FILTER (WHERE r.pm_present AND extract(isodow FROM r.date) BETWEEN 1 AND 5) AS present
  FROM public.attendance_records r
  GROUP BY r.enrollment_id, r.term
), rebuilt AS (
  SELECT totals.enrollment_id, totals.term, totals.present, totals.recorded,
         CASE WHEN t.school_days_managed THEN t.school_days
           WHEN totals.recorded > 0 THEN greatest(totals.recorded, coalesce(s.times_opened, nullif(t.school_days, 0)))
           ELSE coalesce(s.times_opened, nullif(t.school_days, 0), 120) END AS opened,
         CASE WHEN totals.recorded > 0 AND NOT coalesce(t.school_days_managed, false)
           THEN s.times_opened END AS opened_baseline
  FROM totals
  JOIN public.student_enrollments e ON e.id = totals.enrollment_id
  LEFT JOIN public.academic_terms t
    ON t.academic_session_id = e.academic_session_id AND t.term_code = totals.term
  LEFT JOIN public.attendance_summaries s
    ON s.enrollment_id = totals.enrollment_id AND s.term = totals.term
)
INSERT INTO public.attendance_summaries AS s
  (enrollment_id, term, times_opened, times_present, times_absent, register_backed, register_opened_baseline)
SELECT enrollment_id, term, opened, present, greatest(0, opened - present), recorded > 0, opened_baseline
FROM rebuilt
ON CONFLICT (enrollment_id, term) DO UPDATE
SET times_opened = EXCLUDED.times_opened,
    times_present = EXCLUDED.times_present,
    times_absent = EXCLUDED.times_absent,
    register_backed = EXCLUDED.register_backed,
    register_opened_baseline = EXCLUDED.register_opened_baseline,
    updated_at = now();

COMMIT;
