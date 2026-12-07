BEGIN;

CREATE OR REPLACE FUNCTION public.terminal_attendance_version(
  p_class uuid,
  p_session text,
  p_term public.term_code_enum
)
RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  WITH school_session AS (
    SELECT id FROM public.academic_sessions WHERE name = p_session
  ), enrollments AS (
    SELECT e.id, e.student_id, e.class_id
    FROM public.student_enrollments e
    JOIN school_session ss ON ss.id = e.academic_session_id
    JOIN public.students s ON s.id = e.student_id
    WHERE s.class_id = p_class
  )
  SELECT md5(jsonb_build_array(
    (SELECT jsonb_agg(jsonb_build_array(id, student_id, class_id) ORDER BY id) FROM enrollments),
    (SELECT jsonb_agg(jsonb_build_array(t.school_days, t.school_days_managed, t.next_term_begins))
       FROM public.academic_terms t JOIN school_session ss ON ss.id = t.academic_session_id
       WHERE t.term_code = p_term),
    (SELECT jsonb_agg(jsonb_build_array(r.enrollment_id, r.date, r.am_present, r.pm_present)
                      ORDER BY r.enrollment_id, r.date)
       FROM public.attendance_records r JOIN enrollments e ON e.id = r.enrollment_id
       WHERE r.term = p_term AND extract(isodow FROM r.date) BETWEEN 1 AND 5),
    (SELECT jsonb_agg(jsonb_build_array(a.enrollment_id, a.times_opened, a.times_present)
                      ORDER BY a.enrollment_id)
       FROM public.attendance_summaries a JOIN enrollments e ON e.id = a.enrollment_id
       WHERE a.term = p_term)
  )::text);
$$;

CREATE OR REPLACE FUNCTION public.commit_terminal_publication(
  p_class uuid,
  p_session text,
  p_term public.term_code_enum,
  p_actor uuid,
  p_version text,
  p_attendance_version text,
  p_reports jsonb,
  p_results uuid[],
  p_at timestamptz
)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  -- Match commit_publication and promotions before locking the attendance tables.
  LOCK TABLE public.students, public.results, public.student_subject_optouts,
    public.student_enrollments, public.result_snapshots IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.academic_terms, public.attendance_records,
    public.attendance_summaries IN SHARE MODE;

  IF p_attendance_version IS DISTINCT FROM public.terminal_attendance_version(p_class, p_session, p_term) THEN
    RAISE EXCEPTION 'Attendance changed while the reports were built. Refresh before publishing.';
  END IF;
  RETURN public.commit_publication(
    p_class, p_session, p_term, 'TR', p_actor, p_version, p_reports, p_results, p_at, false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.terminal_attendance_version(uuid, text, public.term_code_enum),
  public.commit_terminal_publication(uuid, text, public.term_code_enum, uuid, text, text, jsonb, uuid[], timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.terminal_attendance_version(uuid, text, public.term_code_enum),
  public.commit_terminal_publication(uuid, text, public.term_code_enum, uuid, text, text, jsonb, uuid[], timestamptz)
  TO service_role;

COMMIT;
