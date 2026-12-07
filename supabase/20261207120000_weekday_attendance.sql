BEGIN;
LOCK TABLE public.attendance_records IN SHARE ROW EXCLUSIVE MODE;

-- Keep historical rows for auditing while rejecting new weekend marks.
ALTER TABLE public.attendance_records
  ADD CONSTRAINT attendance_records_weekday
  CHECK (extract(isodow FROM date) BETWEEN 1 AND 5) NOT VALID;

CREATE OR REPLACE FUNCTION public.sync_attendance_summary()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_enrollment_id uuid;
  v_term public.term_code_enum;
  v_present integer;
  v_opened integer;
BEGIN
  v_enrollment_id := COALESCE(NEW.enrollment_id, OLD.enrollment_id);
  v_term := COALESCE(NEW.term, OLD.term);

  -- The enrollment is gone (student/enrollment deleted): nothing to summarise.
  -- Serialize recalculation when two dates are saved for the same enrollment.
  PERFORM 1 FROM public.student_enrollments WHERE id = v_enrollment_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  SELECT count(*) FILTER (WHERE am_present) + count(*) FILTER (WHERE pm_present) INTO v_present
  FROM public.attendance_records
  WHERE enrollment_id = v_enrollment_id
    AND term = v_term
    AND extract(isodow FROM date) BETWEEN 1 AND 5;

  SELECT COALESCE(CASE WHEN t.school_days_managed THEN t.school_days END,
                  s.times_opened, NULLIF(t.school_days, 0), 120) INTO v_opened
  FROM public.student_enrollments se
  LEFT JOIN public.academic_terms t
    ON t.academic_session_id = se.academic_session_id AND t.term_code = v_term
  LEFT JOIN public.attendance_summaries s
    ON s.enrollment_id = se.id AND s.term = v_term
  WHERE se.id = v_enrollment_id;

  INSERT INTO public.attendance_summaries (enrollment_id, term, times_opened, times_present, times_absent, updated_at)
  VALUES (v_enrollment_id, v_term, v_opened, v_present, GREATEST(0, v_opened - v_present), now())
  ON CONFLICT (enrollment_id, term) DO UPDATE
  SET times_opened = EXCLUDED.times_opened,
      times_present = EXCLUDED.times_present,
      times_absent = EXCLUDED.times_absent,
      updated_at = now();

  RETURN COALESCE(NEW, OLD);
END;
$$;

-- Rebuild totals for registers with daily evidence, including weekend-only registers.
-- Summary-only imports and manual entries have no daily marks to rebuild from.
WITH totals AS (
  SELECT enrollment_id, term,
         count(*) FILTER (WHERE extract(isodow FROM date) BETWEEN 1 AND 5 AND am_present)
         + count(*) FILTER (WHERE extract(isodow FROM date) BETWEEN 1 AND 5 AND pm_present) AS present
  FROM public.attendance_records
  GROUP BY enrollment_id, term
), rebuilt AS (
  SELECT totals.enrollment_id, totals.term, totals.present,
         COALESCE(CASE WHEN t.school_days_managed THEN t.school_days END,
                  s.times_opened, NULLIF(t.school_days, 0), 120) AS opened
  FROM totals
  JOIN public.student_enrollments e ON e.id = totals.enrollment_id
  LEFT JOIN public.academic_terms t
    ON t.academic_session_id = e.academic_session_id AND t.term_code = totals.term
  LEFT JOIN public.attendance_summaries s
    ON s.enrollment_id = totals.enrollment_id AND s.term = totals.term
)
INSERT INTO public.attendance_summaries AS s
  (enrollment_id, term, times_opened, times_present, times_absent, updated_at)
SELECT enrollment_id, term, opened, present, greatest(0, opened - present), now()
FROM rebuilt
ON CONFLICT (enrollment_id, term) DO UPDATE
SET times_opened = EXCLUDED.times_opened,
    times_present = EXCLUDED.times_present,
    times_absent = EXCLUDED.times_absent,
    updated_at = now()
WHERE (s.times_opened, s.times_present, s.times_absent)
  IS DISTINCT FROM (EXCLUDED.times_opened, EXCLUDED.times_present, EXCLUDED.times_absent);

COMMIT;
