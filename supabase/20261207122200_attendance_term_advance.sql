BEGIN;

CREATE OR REPLACE FUNCTION public.advance_academic_term(
  p_session text,
  p_term public.term_code_enum,
  p_sessions_opened integer,
  p_next_term_begins date,
  p_acknowledge boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_session_id uuid;
  v_next public.term_code_enum;
  v_open_scores bigint;
BEGIN
  IF p_sessions_opened IS NULL OR p_sessions_opened NOT BETWEEN 1 AND 250 THEN
    RAISE EXCEPTION 'Enter 1 to 250 whole attendance sessions.';
  END IF;
  v_next := CASE p_term WHEN 'term1' THEN 'term2' WHEN 'term2' THEN 'term3' END;
  IF v_next IS NULL THEN
    RAISE EXCEPTION 'This is the last term of the session.';
  END IF;

  SELECT current_session_id INTO v_session_id
  FROM public.app_settings
  WHERE current_session = p_session AND current_term = p_term
  FOR UPDATE;
  IF v_session_id IS NULL THEN
    RAISE EXCEPTION 'The current term changed. Reload Academic Setup.';
  END IF;

  SELECT count(*) INTO v_open_scores
  FROM public.results r
  JOIN public.student_enrollments e ON e.id = r.enrollment_id
  WHERE e.academic_session_id = v_session_id
    AND r.term = p_term
    AND r.status IN ('draft', 'submitted', 'returned');

  IF v_open_scores > 0 AND p_acknowledge IS NOT TRUE THEN
    RETURN jsonb_build_object('advanced', false, 'open_scores', v_open_scores);
  END IF;

  INSERT INTO public.academic_terms AS t
    (academic_session_id, term_code, next_term_begins, allow_teacher_edit)
  VALUES (v_session_id, p_term, p_next_term_begins, false)
  ON CONFLICT (academic_session_id, term_code) DO UPDATE
  SET next_term_begins = coalesce(EXCLUDED.next_term_begins, t.next_term_begins),
      allow_teacher_edit = false;

  INSERT INTO public.academic_terms (academic_session_id, term_code, status)
  VALUES (v_session_id, v_next, 'open')
  ON CONFLICT (academic_session_id, term_code) DO UPDATE
  SET status = EXCLUDED.status;

  UPDATE public.app_settings
  SET current_term = v_next, updated_at = now()
  WHERE current_session_id = v_session_id AND current_term = p_term;

  -- Use the same attendance checks as editing the current term's session total.
  -- A validation failure rolls back the calendar, term lock, and active term.
  PERFORM public.set_current_school_days(p_session, v_next, p_sessions_opened);

  RETURN jsonb_build_object('advanced', true, 'open_scores', v_open_scores);
END;
$$;

REVOKE ALL ON FUNCTION public.advance_academic_term(text, public.term_code_enum, integer, date, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.advance_academic_term(text, public.term_code_enum, integer, date, boolean)
  TO service_role;

COMMIT;
