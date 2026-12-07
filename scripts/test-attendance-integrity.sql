-- Run with psql in an empty, disposable PostgreSQL database.
\set ON_ERROR_STOP on

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
END $$;
CREATE TYPE term_code_enum AS ENUM ('term1', 'term2', 'term3');
CREATE TYPE term_status_enum AS ENUM ('open', 'closed', 'locked');
CREATE TABLE student_enrollments (
  id uuid PRIMARY KEY,
  academic_session_id uuid NOT NULL,
  class_id uuid NOT NULL
);
CREATE TABLE academic_terms (
  academic_session_id uuid,
  term_code term_code_enum,
  school_days integer NOT NULL DEFAULT 120,
  status term_status_enum NOT NULL DEFAULT 'open',
  start_date date,
  end_date date,
  next_term_begins date,
  allow_teacher_edit boolean NOT NULL DEFAULT false,
  updated_at timestamptz DEFAULT now(),
  PRIMARY KEY (academic_session_id, term_code)
);
CREATE TABLE app_settings (
  current_session text,
  current_session_id uuid,
  current_term term_code_enum,
  updated_at timestamptz DEFAULT now()
);
CREATE TABLE results (enrollment_id uuid, term term_code_enum, status text);
CREATE TABLE attendance_records (
  enrollment_id uuid REFERENCES student_enrollments ON DELETE CASCADE,
  term term_code_enum NOT NULL,
  date date NOT NULL,
  am_present boolean NOT NULL DEFAULT true,
  pm_present boolean NOT NULL DEFAULT true,
  recorded_by uuid,
  PRIMARY KEY (enrollment_id, date)
);
CREATE TABLE attendance_summaries (
  enrollment_id uuid REFERENCES student_enrollments ON DELETE CASCADE,
  term term_code_enum,
  times_opened integer NOT NULL CHECK (times_opened >= 0),
  times_present integer NOT NULL CHECK (times_present >= 0),
  times_absent integer NOT NULL CHECK (times_absent >= 0),
  updated_at timestamptz DEFAULT now(),
  PRIMARY KEY (enrollment_id, term)
);
GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON attendance_records, attendance_summaries TO anon, authenticated;
\ir ../supabase/20261124150100_term_attendance_days.sql
\ir ../supabase/20261124150200_attendance_sessions.sql

INSERT INTO app_settings (current_session, current_session_id, current_term)
VALUES ('2026/2027', '00000000-0000-0000-0000-000000000010', 'term1');
INSERT INTO academic_terms (academic_session_id, term_code, school_days, school_days_managed)
VALUES ('00000000-0000-0000-0000-000000000010', 'term1', 120, true);
INSERT INTO student_enrollments VALUES
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-000000000020'),
  ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-000000000020'),
  ('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-000000000020'),
  ('00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000020'),
  ('00000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000020');
INSERT INTO attendance_records (enrollment_id, term, date, am_present, pm_present) VALUES
  ('00000000-0000-0000-0000-000000000001', 'term1', '2026-12-04', true, true),
  ('00000000-0000-0000-0000-000000000001', 'term1', '2026-12-05', true, true),
  ('00000000-0000-0000-0000-000000000001', 'term1', '2026-12-07', false, true),
  ('00000000-0000-0000-0000-000000000003', 'term1', '2026-12-06', true, true),
  ('00000000-0000-0000-0000-000000000005', 'term1', '2026-12-07', true, false);
INSERT INTO attendance_summaries (enrollment_id, term, times_opened, times_present, times_absent) VALUES
  ('00000000-0000-0000-0000-000000000001', 'term1', 120, 0, 120),
  ('00000000-0000-0000-0000-000000000002', 'term1', 120, 60, 60),
  ('00000000-0000-0000-0000-000000000005', 'term1', 90, 1, 89);

-- Verify the release also works if the weekend constraint is already installed.
\ir ../supabase/20261207120000_weekday_attendance.sql
\ir ../supabase/20261207122000_attendance_integrity.sql

DO $$
DECLARE
  pupil uuid := '00000000-0000-0000-0000-000000000001';
  manual uuid := '00000000-0000-0000-0000-000000000002';
  weekend uuid := '00000000-0000-0000-0000-000000000003';
  unmanaged uuid := '00000000-0000-0000-0000-000000000004';
  historical uuid := '00000000-0000-0000-0000-000000000005';
BEGIN
  IF has_table_privilege('authenticated', 'attendance_records', 'INSERT,UPDATE,DELETE,TRUNCATE')
    OR has_table_privilege('anon', 'attendance_summaries', 'INSERT,UPDATE,DELETE,TRUNCATE')
    OR NOT has_table_privilege('authenticated', 'attendance_records', 'SELECT') THEN
    RAISE EXCEPTION 'Attendance writes must go through the service with existing reads preserved';
  END IF;
  IF (SELECT times_present FROM attendance_summaries WHERE enrollment_id = pupil) IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'Backfill should count both weekday sessions and remove weekends';
  END IF;
  IF (SELECT times_present FROM attendance_summaries WHERE enrollment_id = weekend) IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'A weekend-only legacy register should contribute zero';
  END IF;
  IF (SELECT times_present FROM attendance_summaries WHERE enrollment_id = manual) IS DISTINCT FROM 60 THEN
    RAISE EXCEPTION 'Summary-only attendance should survive the backfill';
  END IF;
  BEGIN
    INSERT INTO attendance_records (enrollment_id, term, date, am_present)
    VALUES (pupil, 'term1', '2026-12-13', true);
    RAISE EXCEPTION 'Sunday attendance accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE attendance_records SET term = 'term2' WHERE enrollment_id = pupil AND date = '2026-12-07';
    RAISE EXCEPTION 'An existing date was moved into a different term';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO attendance_records (enrollment_id, term, date) VALUES (pupil, 'term1', '2026-12-08');
    RAISE EXCEPTION 'A row with neither session marked was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO attendance_records (enrollment_id, term, date, am_present)
  VALUES (pupil, 'term1', '2026-12-08', true), (manual, 'term1', '2026-12-08', false),
         (unmanaged, 'term1', '2026-12-08', true);
  IF NOT EXISTS (SELECT 1 FROM attendance_records
    WHERE enrollment_id = pupil AND date = '2026-12-08' AND am_present AND pm_present IS NULL) THEN
    RAISE EXCEPTION 'An untouched afternoon must remain unmarked';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM attendance_summaries
    WHERE enrollment_id = pupil AND times_present = 4 AND times_opened = 120) THEN
    RAISE EXCEPTION 'The saved morning should add once to the managed term total';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM attendance_summaries
    WHERE enrollment_id = manual AND times_present = 0 AND manual_times_present = 60 AND register_backed) THEN
    RAISE EXCEPTION 'A real marked absence must be counted and preserve the earlier manual total';
  END IF;
  BEGIN
    PERFORM set_current_school_days('2026/2027', 'term1', 50);
    RAISE EXCEPTION 'Calendar reduction silently invalidated the earlier manual total';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF (SELECT school_days FROM academic_terms) IS DISTINCT FROM 120 THEN
    RAISE EXCEPTION 'Calendar reduction was partially committed';
  END IF;
  UPDATE attendance_records SET pm_present = true WHERE enrollment_id = historical;
  IF NOT EXISTS (SELECT 1 FROM attendance_summaries
    WHERE enrollment_id = historical AND times_opened = 90 AND times_present = 2 AND times_absent = 88) THEN
    RAISE EXCEPTION 'The historical opened total should survive migration and correction';
  END IF;
  UPDATE attendance_records SET pm_present = false WHERE enrollment_id = unmanaged;
  IF NOT EXISTS (SELECT 1 FROM attendance_summaries
    WHERE enrollment_id = unmanaged AND times_opened = 2 AND times_present = 1 AND times_absent = 1) THEN
    RAISE EXCEPTION 'An unmanaged term should use the saved sessions without inventing a planned total';
  END IF;
  UPDATE attendance_records SET pm_present = NULL WHERE enrollment_id = unmanaged;
  IF NOT EXISTS (SELECT 1 FROM attendance_summaries
    WHERE enrollment_id = unmanaged AND times_opened = 1 AND times_absent = 0) THEN
    RAISE EXCEPTION 'An unmarked session should not remain as an absence in an unmanaged term';
  END IF;
  DELETE FROM attendance_records WHERE enrollment_id IN (manual, unmanaged);
  IF NOT EXISTS (SELECT 1 FROM attendance_summaries
    WHERE enrollment_id = manual AND times_present = 60 AND NOT register_backed AND manual_times_present IS NULL) THEN
    RAISE EXCEPTION 'Deleting the last mark did not restore the previous manual total';
  END IF;
  IF EXISTS (SELECT 1 FROM attendance_summaries WHERE enrollment_id = unmanaged) THEN
    RAISE EXCEPTION 'An empty daily register should not leave behind a derived summary';
  END IF;
  DELETE FROM student_enrollments WHERE id = pupil;
  IF EXISTS (SELECT 1 FROM attendance_summaries WHERE enrollment_id = pupil)
    OR EXISTS (SELECT 1 FROM attendance_records WHERE enrollment_id = pupil) THEN
    RAISE EXCEPTION 'Deleting an enrollment failed to cascade';
  END IF;
END $$;

\ir test-attendance-save-rpc.sql
\ir ../supabase/20261207122200_attendance_term_advance.sql

DO $$
DECLARE
  pupil uuid := '00000000-0000-0000-0000-000000000002';
  session_id uuid := '00000000-0000-0000-0000-000000000010';
  outcome jsonb;
BEGIN
  INSERT INTO results VALUES (pupil, 'term1', 'draft');
  INSERT INTO attendance_summaries (enrollment_id, term, times_opened, times_present, times_absent)
  VALUES (pupil, 'term2', 90, 60, 30);
  UPDATE academic_terms SET allow_teacher_edit = true WHERE term_code = 'term1';

  outcome := advance_academic_term('2026/2027', 'term1', 100, '2027-01-04', false);
  IF outcome IS DISTINCT FROM '{"advanced":false,"open_scores":1}'::jsonb THEN
    RAISE EXCEPTION 'An unacknowledged draft must prevent advancing';
  END IF;
  BEGIN
    PERFORM advance_academic_term('2026/2027', 'term1', 50, '2027-01-04', true);
    RAISE EXCEPTION 'Advancing accepted a total below existing attendance';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF NOT EXISTS (SELECT 1 FROM app_settings WHERE current_term = 'term1')
    OR NOT EXISTS (SELECT 1 FROM academic_terms WHERE term_code = 'term1' AND allow_teacher_edit AND next_term_begins IS NULL)
    OR EXISTS (SELECT 1 FROM academic_terms WHERE term_code = 'term2') THEN
    RAISE EXCEPTION 'Term advance committed partial settings on calendar failure';
  END IF;

  outcome := advance_academic_term('2026/2027', 'term1', 100, '2027-01-04', true);
  IF outcome IS DISTINCT FROM '{"advanced":true,"open_scores":1}'::jsonb
    OR NOT EXISTS (SELECT 1 FROM app_settings WHERE current_term = 'term2')
    OR NOT EXISTS (SELECT 1 FROM academic_terms WHERE academic_session_id = session_id AND term_code = 'term1'
      AND NOT allow_teacher_edit AND next_term_begins = '2027-01-04')
    OR NOT EXISTS (SELECT 1 FROM academic_terms WHERE academic_session_id = session_id AND term_code = 'term2'
      AND school_days_managed AND school_days = 100)
    OR NOT EXISTS (SELECT 1 FROM attendance_summaries WHERE enrollment_id = pupil AND term = 'term2'
      AND times_opened = 100 AND times_present = 60 AND times_absent = 40) THEN
    RAISE EXCEPTION 'Valid term advance did not save all attendance and calendar changes';
  END IF;

  BEGIN
    PERFORM advance_academic_term('2026/2027', 'term1', 100, NULL, true);
    RAISE EXCEPTION 'A stale term advance was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'The current term changed. Reload Academic Setup.' THEN RAISE; END IF;
  END;
END $$;
