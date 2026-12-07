BEGIN;

-- Service-role entry points for atomic attendance edits. The route authenticates
-- the caller and checks the class assignment before passing authorized enrollments.
CREATE OR REPLACE FUNCTION public.save_attendance_day(
  p_term public.term_code_enum,
  p_date date,
  p_recorded_by uuid,
  p_session_id uuid,
  p_class_id uuid,
  p_teacher boolean,
  p_records jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_patch jsonb;
  v_enrollment_id uuid;
  v_current public.attendance_records%ROWTYPE;
  v_am boolean;
  v_pm boolean;
  v_term_start date;
  v_term_end date;
  v_teacher_editable boolean;
  v_current_term boolean;
BEGIN
  IF p_date IS NULL OR extract(isodow FROM p_date) NOT BETWEEN 1 AND 5 THEN
    RAISE EXCEPTION 'Attendance can only be recorded Monday through Friday.' USING ERRCODE = '22023';
  END IF;

  -- Lock settings before the term, matching academic setup's lock order.
  IF p_teacher THEN
    SELECT true INTO v_current_term FROM public.app_settings
    WHERE current_session_id = p_session_id AND current_term = p_term
    FOR SHARE;
  END IF;
  SELECT start_date, end_date, allow_teacher_edit INTO v_term_start, v_term_end, v_teacher_editable
  FROM public.academic_terms
  WHERE academic_session_id = p_session_id AND term_code = p_term
  FOR SHARE;
  IF p_teacher AND NOT (coalesce(v_current_term, false) OR coalesce(v_teacher_editable, false)) THEN
    RAISE EXCEPTION 'This term is locked for teachers. Reload attendance and check the selected term.' USING ERRCODE = '42501';
  END IF;
  IF p_date < v_term_start OR p_date > v_term_end THEN
    RAISE EXCEPTION 'The attendance date falls outside the selected term.' USING ERRCODE = '22023';
  END IF;

  -- Lock before reading current marks, even when the selected date has no row.
  -- A stable order prevents two class saves from locking pupils in reverse order.
  FOR v_patch IN
    SELECT value FROM jsonb_array_elements(p_records) ORDER BY value->>'enrollment_id'
  LOOP
    v_enrollment_id := (v_patch->>'enrollment_id')::uuid;
    PERFORM 1 FROM public.student_enrollments
    WHERE id = v_enrollment_id AND academic_session_id = p_session_id AND class_id = p_class_id
    FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'The class roster changed. Reload attendance before saving.' USING ERRCODE = '40001';
    END IF;

    SELECT * INTO v_current FROM public.attendance_records
    WHERE enrollment_id = v_enrollment_id AND date = p_date;
    IF v_current.term IS NOT NULL AND v_current.term <> p_term THEN
      RAISE EXCEPTION 'This date already has attendance in a different term.' USING ERRCODE = '40001';
    END IF;

    IF (v_patch ? 'am_present') <> (v_patch ? 'expected_am')
      OR (v_patch ? 'pm_present') <> (v_patch ? 'expected_pm') THEN
      RAISE EXCEPTION 'Reload attendance and review the marks before saving.' USING ERRCODE = '40001';
    END IF;

    v_am := CASE WHEN v_patch ? 'am_present' THEN (v_patch->>'am_present')::boolean ELSE v_current.am_present END;
    v_pm := CASE WHEN v_patch ? 'pm_present' THEN (v_patch->>'pm_present')::boolean ELSE v_current.pm_present END;
    -- A matching desired value makes retrying an already committed edit safe.
    IF (v_patch ? 'expected_am' AND v_current.am_present IS DISTINCT FROM (v_patch->>'expected_am')::boolean
        AND v_current.am_present IS DISTINCT FROM v_am)
      OR (v_patch ? 'expected_pm' AND v_current.pm_present IS DISTINCT FROM (v_patch->>'expected_pm')::boolean
        AND v_current.pm_present IS DISTINCT FROM v_pm) THEN
      RAISE EXCEPTION 'Attendance changed since it was loaded. Reload this date and review the marks before saving.' USING ERRCODE = '40001';
    END IF;

    IF (v_am, v_pm) IS NOT DISTINCT FROM (v_current.am_present, v_current.pm_present) THEN
      CONTINUE;
    END IF;
    IF v_am IS NULL AND v_pm IS NULL THEN
      DELETE FROM public.attendance_records WHERE enrollment_id = v_enrollment_id AND date = p_date;
    ELSE
      INSERT INTO public.attendance_records (enrollment_id, term, date, am_present, pm_present, recorded_by)
      VALUES (v_enrollment_id, p_term, p_date, v_am, v_pm, p_recorded_by)
      ON CONFLICT (enrollment_id, date) DO UPDATE
      SET term = EXCLUDED.term, am_present = EXCLUDED.am_present, pm_present = EXCLUDED.pm_present,
          recorded_by = EXCLUDED.recorded_by;
    END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_manual_attendance(
  p_term public.term_code_enum,
  p_session_id uuid,
  p_class_id uuid,
  p_teacher boolean,
  p_records jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_patch jsonb;
  v_enrollment_id uuid;
  v_current public.attendance_summaries%ROWTYPE;
  v_managed_opened integer;
  v_teacher_editable boolean;
  v_current_term boolean;
  v_opened integer;
  v_present integer;
BEGIN
  IF p_teacher THEN
    SELECT true INTO v_current_term FROM public.app_settings
    WHERE current_session_id = p_session_id AND current_term = p_term
    FOR SHARE;
  END IF;
  SELECT CASE WHEN school_days_managed THEN school_days END, allow_teacher_edit
  INTO v_managed_opened, v_teacher_editable
  FROM public.academic_terms
  WHERE academic_session_id = p_session_id AND term_code = p_term
  FOR SHARE;
  IF p_teacher AND NOT (coalesce(v_current_term, false) OR coalesce(v_teacher_editable, false)) THEN
    RAISE EXCEPTION 'This term is locked for teachers. Reload attendance and check the selected term.' USING ERRCODE = '42501';
  END IF;

  FOR v_patch IN
    SELECT value FROM jsonb_array_elements(p_records) ORDER BY value->>'enrollment_id'
  LOOP
    v_enrollment_id := (v_patch->>'enrollment_id')::uuid;
    PERFORM 1 FROM public.student_enrollments
    WHERE id = v_enrollment_id AND academic_session_id = p_session_id AND class_id = p_class_id
    FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'The class roster changed. Reload attendance before saving.' USING ERRCODE = '40001';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.attendance_records
      WHERE enrollment_id = v_enrollment_id AND term = p_term
        AND extract(isodow FROM date) BETWEEN 1 AND 5
        AND (am_present IS NOT NULL OR pm_present IS NOT NULL)
    ) THEN
      RAISE EXCEPTION 'Edit saved daily marks in the Daily Register to change their term totals.' USING ERRCODE = '40001';
    END IF;

    IF NOT (v_patch ? 'expected_opened' AND v_patch ? 'expected_present') THEN
      RAISE EXCEPTION 'Reload attendance and review the term totals before saving.' USING ERRCODE = '40001';
    END IF;
    v_opened := (v_patch->>'times_opened')::integer;
    v_present := (v_patch->>'times_present')::integer;
    IF v_opened IS NULL OR v_present IS NULL OR v_opened < 0 OR v_present NOT BETWEEN 0 AND v_opened THEN
      RAISE EXCEPTION 'Enter valid whole numbers for sessions opened and present.' USING ERRCODE = '22023';
    END IF;
    IF v_managed_opened IS NOT NULL AND v_opened <> v_managed_opened THEN
      RAISE EXCEPTION 'The term total changed. Reload attendance before saving.' USING ERRCODE = '40001';
    END IF;

    SELECT * INTO v_current FROM public.attendance_summaries
    WHERE enrollment_id = v_enrollment_id AND term = p_term;
    IF (v_opened, v_present) IS NOT DISTINCT FROM (v_current.times_opened, v_current.times_present) THEN
      CONTINUE;
    END IF;
    IF v_patch ? 'expected_opened'
      AND (v_current.times_opened, v_current.times_present)
        IS DISTINCT FROM ((v_patch->>'expected_opened')::integer, (v_patch->>'expected_present')::integer) THEN
      RAISE EXCEPTION 'Term totals changed since they were loaded. Reload attendance before saving.' USING ERRCODE = '40001';
    END IF;

    INSERT INTO public.attendance_summaries (enrollment_id, term, times_opened, times_present, times_absent, updated_at)
    VALUES (v_enrollment_id, p_term, v_opened, v_present, v_opened - v_present, now())
    ON CONFLICT (enrollment_id, term) DO UPDATE
    SET times_opened = EXCLUDED.times_opened, times_present = EXCLUDED.times_present,
        times_absent = EXCLUDED.times_absent, updated_at = now();
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.save_attendance_day(public.term_code_enum, date, uuid, uuid, uuid, boolean, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_attendance_day(public.term_code_enum, date, uuid, uuid, uuid, boolean, jsonb)
  TO service_role;

REVOKE ALL ON FUNCTION public.save_manual_attendance(public.term_code_enum, uuid, uuid, boolean, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_manual_attendance(public.term_code_enum, uuid, uuid, boolean, jsonb)
  TO service_role;

COMMIT;
