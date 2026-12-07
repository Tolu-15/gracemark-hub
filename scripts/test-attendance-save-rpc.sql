-- Included after the integrity fixture has seeded its isolated attendance tables.
\ir ../supabase/20261207122100_attendance_save_rpc.sql

DO $$
DECLARE
  pupil uuid := '00000000-0000-0000-0000-000000000002';
  other_pupil uuid := '00000000-0000-0000-0000-000000000003';
  session_id uuid := '00000000-0000-0000-0000-000000000010';
  class_id uuid := '00000000-0000-0000-0000-000000000020';
  teacher uuid := '00000000-0000-0000-0000-000000000030';
  monday date := '2026-12-07';
  tuesday date := '2026-12-08';
  morning jsonb := jsonb_build_object('enrollment_id', pupil, 'am_present', true, 'expected_am', NULL);
  afternoon jsonb := jsonb_build_object('enrollment_id', pupil, 'pm_present', false, 'expected_pm', NULL);
BEGIN
  IF has_function_privilege('authenticated',
      'public.save_attendance_day(public.term_code_enum,date,uuid,uuid,uuid,boolean,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'An authenticated caller can bypass the attendance API';
  END IF;

  UPDATE academic_terms SET start_date = monday, end_date = '2026-12-18'
  WHERE academic_session_id = session_id AND term_code = 'term1';
  BEGIN
    PERFORM save_attendance_day('term1', '2026-12-04', teacher, session_id, class_id, true, jsonb_build_array(morning));
    RAISE EXCEPTION 'Attendance date earlier than term start accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM save_attendance_day('term2', monday, teacher, session_id, class_id, true, jsonb_build_array(morning));
    RAISE EXCEPTION 'Teacher saved attendance for a closed term';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  PERFORM save_attendance_day('term1', monday, teacher, session_id, class_id, true, jsonb_build_array(morning));
  PERFORM save_attendance_day('term1', monday, teacher, session_id, class_id, true, jsonb_build_array(afternoon));
  PERFORM save_attendance_day('term1', monday, teacher, session_id, class_id, true, jsonb_build_array(morning));
  IF NOT EXISTS (SELECT 1 FROM attendance_records WHERE enrollment_id = pupil AND date = monday
      AND am_present = true AND pm_present = false) THEN
    RAISE EXCEPTION 'Independent or replayed patches changed an untouched mark';
  END IF;

  BEGIN
    PERFORM save_attendance_day('term2', monday, teacher, session_id, class_id, false,
      jsonb_build_array(morning));
    RAISE EXCEPTION 'A date with an existing mark moved to a different term';
  EXCEPTION WHEN serialization_failure THEN NULL;
  END;
  BEGIN
    PERFORM save_attendance_day('term1', monday, teacher, session_id, class_id, true, jsonb_build_array(
      jsonb_build_object('enrollment_id', pupil, 'am_present', false, 'expected_am', true),
      jsonb_build_object('enrollment_id', other_pupil, 'am_present', false, 'expected_am', true)
    ));
    RAISE EXCEPTION 'A stale edit was accepted';
  EXCEPTION WHEN serialization_failure THEN NULL;
  END;
  IF NOT EXISTS (SELECT 1 FROM attendance_records WHERE enrollment_id = pupil AND date = monday
      AND am_present = true) THEN
    RAISE EXCEPTION 'A stale edit partially committed the class batch';
  END IF;

  BEGIN
    PERFORM save_manual_attendance('term1', session_id, class_id, true, jsonb_build_array(
      jsonb_build_object('enrollment_id', pupil, 'times_opened', 120, 'times_present', 10,
        'expected_opened', 120, 'expected_present', 60)
    ));
    RAISE EXCEPTION 'Manual totals overwrote register-backed attendance';
  EXCEPTION WHEN serialization_failure THEN NULL;
  END;

  PERFORM save_attendance_day('term1', tuesday, teacher, session_id, class_id, true, jsonb_build_array(morning));
  PERFORM save_attendance_day('term1', monday, teacher, session_id, class_id, true, jsonb_build_array(
    jsonb_build_object('enrollment_id', pupil, 'am_present', NULL, 'pm_present', NULL,
      'expected_am', true, 'expected_pm', false)
  ));
  IF EXISTS (SELECT 1 FROM attendance_records WHERE enrollment_id = pupil AND date = monday)
    OR NOT EXISTS (SELECT 1 FROM attendance_records WHERE enrollment_id = pupil AND date = tuesday AND am_present) THEN
    RAISE EXCEPTION 'Clearing one day changed the wrong register date';
  END IF;
  PERFORM save_attendance_day('term1', tuesday, teacher, session_id, class_id, true, jsonb_build_array(
    jsonb_build_object('enrollment_id', pupil, 'am_present', NULL, 'expected_am', true)
  ));
  IF NOT EXISTS (SELECT 1 FROM attendance_summaries WHERE enrollment_id = pupil AND times_present = 60) THEN
    RAISE EXCEPTION 'Clearing the last daily mark failed to restore the prior summary';
  END IF;
  BEGIN
    PERFORM save_manual_attendance('term1', session_id, class_id, true, jsonb_build_array(
      jsonb_build_object('enrollment_id', pupil, 'times_opened', 120, 'times_present', 20,
        'expected_opened', 120, 'expected_present', 10)
    ));
    RAISE EXCEPTION 'A stale manual edit was accepted';
  EXCEPTION WHEN serialization_failure THEN NULL;
  END;
  PERFORM save_manual_attendance('term1', session_id, class_id, true, jsonb_build_array(
    jsonb_build_object('enrollment_id', pupil, 'times_opened', 120, 'times_present', 20,
      'expected_opened', 120, 'expected_present', 60)
  ));
  IF NOT EXISTS (SELECT 1 FROM attendance_summaries WHERE enrollment_id = pupil AND times_present = 20) THEN
    RAISE EXCEPTION 'A guarded manual edit failed';
  END IF;
END $$;
