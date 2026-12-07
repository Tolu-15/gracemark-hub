-- Run after test-academic-transactions.sql in the same disposable database.
\set ON_ERROR_STOP on
ALTER TABLE academic_terms
  ADD COLUMN school_days integer,
  ADD COLUMN school_days_managed boolean,
  ADD COLUMN next_term_begins date;
CREATE TABLE attendance_records (
  enrollment_id uuid NOT NULL,
  term term_code_enum NOT NULL,
  date date NOT NULL,
  am_present boolean,
  pm_present boolean,
  PRIMARY KEY (enrollment_id, date)
);
CREATE TABLE attendance_summaries (
  enrollment_id uuid NOT NULL,
  term term_code_enum NOT NULL,
  times_opened integer NOT NULL,
  times_present integer NOT NULL,
  PRIMARY KEY (enrollment_id, term)
);
\ir ../supabase/20261207122300_terminal_attendance_publication.sql

DO $$
DECLARE
  class_id uuid := gen_random_uuid();
  other_class uuid := gen_random_uuid();
  pupil uuid := gen_random_uuid();
  other_pupil uuid := gen_random_uuid();
  enrollment uuid := gen_random_uuid();
  other_enrollment uuid := gen_random_uuid();
  school_session uuid := gen_random_uuid();
  session_name text := 'terminal-attendance-fixture';
  actor uuid := gen_random_uuid();
  score uuid := gen_random_uuid();
  version text;
  attendance_version text;
  reports jsonb := jsonb_build_array(jsonb_build_object('student', jsonb_build_object('id', pupil)));
  message text;
  published integer;
BEGIN
  IF has_function_privilege('authenticated',
      'public.terminal_attendance_version(uuid,text,public.term_code_enum)', 'EXECUTE') OR
     has_function_privilege('authenticated',
      'public.commit_terminal_publication(uuid,text,public.term_code_enum,uuid,text,text,jsonb,uuid[],timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'An authenticated caller can bypass the publication API';
  END IF;

  INSERT INTO classes VALUES (class_id, 'JSS 1A', 'junior'), (other_class, 'JSS 1B', 'junior');
  INSERT INTO students(id, name, class_id) VALUES (pupil, 'Fixture', class_id), (other_pupil, 'Other', other_class);
  INSERT INTO academic_sessions(id, name, status, is_current) VALUES (school_session, session_name, 'active', true);
  INSERT INTO app_settings VALUES (session_name, 'term1');
  INSERT INTO academic_terms(academic_session_id, term_code, school_days, school_days_managed)
    VALUES (school_session, 'term1', 120, true);
  INSERT INTO student_enrollments(id, student_id, academic_session_id, class_id, status)
    VALUES (enrollment, pupil, school_session, class_id, 'active'),
           (other_enrollment, other_pupil, school_session, other_class, 'active');
  INSERT INTO results(id, student_id, class_id, session, term, status, tr_status)
    VALUES (score, pupil, class_id, session_name, 'term1', 'approved', 'draft');

  version := publication_version(class_id, session_name, 'term1');
  attendance_version := terminal_attendance_version(class_id, session_name, 'term1');
  INSERT INTO attendance_records VALUES
    (other_enrollment, 'term1', '2026-12-07', true, true),
    (enrollment, 'term2', '2026-12-08', true, true),
    (enrollment, 'term1', '2026-12-05', true, true);
  IF attendance_version IS DISTINCT FROM terminal_attendance_version(class_id, session_name, 'term1') THEN
    RAISE EXCEPTION 'Unrelated attendance invalidated the terminal report';
  END IF;

  INSERT INTO attendance_records VALUES (enrollment, 'term1', '2026-12-07', true, NULL);
  BEGIN
    PERFORM commit_terminal_publication(class_id, session_name, 'term1', actor, version,
      attendance_version, reports, ARRAY[score], now());
    RAISE EXCEPTION 'A report with a stale attendance version was published';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS message = MESSAGE_TEXT;
    IF message <> 'Attendance changed while the reports were built. Refresh before publishing.' THEN
      RAISE;
    END IF;
  END;
  IF EXISTS (SELECT 1 FROM result_snapshots WHERE enrollment_id = enrollment) OR
     NOT EXISTS (SELECT 1 FROM results WHERE id = score AND tr_status = 'draft') THEN
    RAISE EXCEPTION 'Stale publication changed reports or score status';
  END IF;

  attendance_version := terminal_attendance_version(class_id, session_name, 'term1');
  INSERT INTO attendance_summaries VALUES (enrollment, 'term1', 120, 1);
  IF attendance_version IS NOT DISTINCT FROM terminal_attendance_version(class_id, session_name, 'term1') THEN
    RAISE EXCEPTION 'A summary edit did not change the attendance version';
  END IF;

  attendance_version := terminal_attendance_version(class_id, session_name, 'term1');
  UPDATE academic_terms SET school_days = 130 WHERE academic_session_id = school_session AND term_code = 'term1';
  IF attendance_version IS NOT DISTINCT FROM terminal_attendance_version(class_id, session_name, 'term1') THEN
    RAISE EXCEPTION 'A term total edit did not change the attendance version';
  END IF;

  attendance_version := terminal_attendance_version(class_id, session_name, 'term1');
  published := commit_terminal_publication(class_id, session_name, 'term1', actor, version,
    attendance_version, reports, ARRAY[score], now());
  IF published <> 1 OR NOT EXISTS (SELECT 1 FROM result_snapshots WHERE enrollment_id = enrollment AND report_type = 'TR') THEN
    RAISE EXCEPTION 'The current attendance version failed to publish';
  END IF;
  RAISE NOTICE 'Terminal attendance publication checks passed';
END $$;
