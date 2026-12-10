import { NextRequest, NextResponse } from "next/server";
import { canManageClass, requireApiActor, ApiActor } from "@/lib/apiAuth";
import { loadDailyAttendance } from "@/lib/dailyAttendance";
import { buildAttendanceOverview, isAttendanceMonth } from "@/lib/attendanceOverview";
import { isAttendanceWeekday } from "@/lib/attendanceDate";
import { resolveAttendanceTotals } from "@/lib/attendanceTotals";
import { isTermCode } from "@/lib/serverContext";
import { isTermEditable } from "@/lib/termPermissions";

type Service = ApiActor["service"];

const isMark = (value: unknown) => value === null || typeof value === "boolean";

function isSessionCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function saveError(error: { code?: string; message: string }) {
  switch (error.code) {
    case "40001":
    case "23514":
      return NextResponse.json({ error: error.message }, { status: 409 });
    case "42501":
      return NextResponse.json({ error: error.message }, { status: 403 });
    case "22023":
      return NextResponse.json({ error: error.message }, { status: 400 });
    default:
      throw error;
  }
}

/** Resolves the academic session row by name, falling back to the active session. */
async function resolveSession(service: Service, name?: string | null) {
  const query = service.from("academic_sessions").select("id, name, is_current");
  const { data, error } = await (name ? query.eq("name", name) : query.eq("is_current", true))
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data?.id ? data : null;
}

/**
 * Active enrollments (one per student) for a class in a session.
 *
 * The class roster itself comes from students.class_id — the same source every
 * other page (score entry, gradebook, etc.) uses — rather than from
 * student_enrollments alone. Admin > Students (both "Add Student" and bulk
 * import) only ever writes students.class_id and never creates a
 * student_enrollments row, so a class teacher's own class could otherwise show
 * zero students here even though every other page saw the full roster. Any
 * student on the roster with no enrollment row yet for this session gets one
 * created on the fly; a student with an existing but non-active row (withdrawn,
 * transferred) is left alone and excluded, same as before.
 */
async function loadEnrollments(service: Service, classId: string, sessionId: string, current: boolean, readOnly = false) {
  if (!current) {
    const { data, error } = await service.from("student_enrollments")
      .select("id, student_id, students(name, full_name, admission_no)")
      .eq("class_id", classId).eq("academic_session_id", sessionId);
    if (error) throw error;
    return (data || []).map((e: any) => ({ enrollmentId: e.id as string, studentId: e.student_id as string,
      name: String(e.students?.full_name || e.students?.name || ""), admissionNo: String(e.students?.admission_no || "") }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  const { data: classStudents, error: csErr } = await service
    .from("students")
    .select("id, full_name, name, admission_no")
    .eq("class_id", classId);
  if (csErr) throw csErr;
  if (!classStudents?.length) return [];

  const studentIds = classStudents.map((s: any) => s.id);
  async function readEnrollments() {
    const { data, error } = await service.from("student_enrollments")
      .select("id, student_id, status, class_id")
      .eq("academic_session_id", sessionId)
      .in("student_id", studentIds);
    if (error) throw error;
    return new Map<string, { id: string; status: string }>(
      (data || []).map((e) => [e.student_id, { id: e.id, status: e.class_id === classId ? e.status : "other class" }])
    );
  }

  let byStudent = await readEnrollments();
  const toCreate = classStudents.filter((student) => !byStudent.has(student.id));
  if (!readOnly && toCreate.length) {
    const { error } = await service.from("student_enrollments").upsert(
      toCreate.map((student) => ({
        student_id: student.id,
        academic_session_id: sessionId,
        class_id: classId,
        status: "active",
      })),
      { onConflict: "student_id,academic_session_id", ignoreDuplicates: true }
    );
    if (error) throw error;
    byStudent = await readEnrollments();
  }

  return classStudents
    .filter((s: any) => byStudent.get(s.id)?.status === "active" || (readOnly && !byStudent.has(s.id)))
    .map((s: any) => {
      const e = byStudent.get(s.id);
      return {
        enrollmentId: e?.id ?? "",
        studentId: s.id as string,
        name: (s.full_name || s.name || "") as string,
        admissionNo: (s.admission_no || "") as string,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function GET(req: NextRequest) {
  const authorization = await requireApiActor(req, ["admin", "teacher"]);
  if ("response" in authorization) return authorization.response;
  const { service } = authorization.actor;

  const { searchParams } = new URL(req.url);
  const classId = searchParams.get("class_id");
  const term = searchParams.get("term") || "term1";
  const date = searchParams.get("date");
  const month = searchParams.get("overview_month");
  if (month !== null && !isAttendanceMonth(month)) {
    return NextResponse.json({ error: "Select a valid month." }, { status: 400 });
  }

  if (!classId) {
    return NextResponse.json({ error: "class_id is required." }, { status: 400 });
  }

  if (!isTermCode(term)) {
    return NextResponse.json({ error: "Select a valid academic term." }, { status: 400 });
  }

  try {
    const session = await resolveSession(service, searchParams.get("session"));
    if (!session) {
      if (month) return NextResponse.json({ error: "Academic session not found." }, { status: 404 });
      return NextResponse.json({ ok: true, students: [], managedDays: null, totalSessionsRecorded: 0, datesCount: 0 });
    }

    if (!(await canManageClass(authorization.actor, classId, session.id))) {
      return NextResponse.json({ error: "Class teacher access required." }, { status: 403 });
    }
    const { data: termConfig, error: termError } = await service.from("academic_terms")
      .select("school_days,school_days_managed,start_date,end_date").eq("academic_session_id", session.id).eq("term_code", term).maybeSingle();
    if (termError) throw termError;
    const managedDays = termConfig?.school_days_managed ? Number(termConfig.school_days) : null;
    const roster = await loadEnrollments(service, classId, session.id, session.is_current, Boolean(month));
    if (month) {
      const students = roster.map(({ studentId, name, admissionNo }) => ({ studentId, name, admissionNo }));
      const ids = roster.map((student) => student.enrollmentId).filter(Boolean);
      const { overviewMarks } = await loadDailyAttendance(service, ids, term, null, month);
      return NextResponse.json({
        students,
        ...buildAttendanceOverview(month, termConfig?.start_date, termConfig?.end_date, roster, overviewMarks),
      }, { headers: { "Cache-Control": "private, no-store" } });
    }
    if (!roster.length) {
      return NextResponse.json({ ok: true, students: [], managedDays, totalSessionsRecorded: 0, datesCount: 0 });
    }
    const enrollmentIds = roster.map((r) => r.enrollmentId);

    const { dayMarks, presentCounts, markedCounts, dates, sessionsRecorded } = await loadDailyAttendance(service, enrollmentIds, term, date);

    const { data: summaries, error: sumErr } = await service
      .from("attendance_summaries")
      .select("enrollment_id, times_present, times_opened, times_absent")
      .in("enrollment_id", enrollmentIds)
      .eq("term", term);
    if (sumErr) throw sumErr;

    const summaryMap: Record<string, any> = {};
    (summaries || []).forEach((s: any) => (summaryMap[s.enrollment_id] = s));

    const students = roster.map((r) => {
      const daily = dayMarks.get(r.enrollmentId);
      const summary = summaryMap[r.enrollmentId];
      const dailyPresent = presentCounts.get(r.enrollmentId);
      const dailyMarkedCount = markedCounts.get(r.enrollmentId);

      const { opened, present, absent } = resolveAttendanceTotals({
        managedOpened: managedDays,
        storedOpened: summary?.times_opened,
        termOpened: termConfig?.school_days,
        markedSessions: dailyMarkedCount,
        sessionsRecorded,
        dailyPresent,
        manualPresent: summary?.times_present,
      });

      return {
        student_id: r.studentId,
        name: r.name,
        admission_no: r.admissionNo,
        am: daily?.am ?? null,
        pm: daily?.pm ?? null,
        hasSavedDay: Boolean(daily),
        timesPresent: present,
        timesOpened: opened,
        timesAbsent: absent,
        savedSummaryOpened: summary?.times_opened ?? null,
        savedSummaryPresent: summary?.times_present ?? null,
        hasDailyRecords: dailyPresent !== undefined,
        dailyPresentCount: dailyPresent ?? 0,
        dailyMarkedCount: dailyMarkedCount ?? 0,
      };
    });

    return NextResponse.json({
      ok: true,
      students,
      managedDays,
      totalSessionsRecorded: sessionsRecorded,
      datesCount: dates.size,
    });
  } catch (err: any) {
    console.error("GET /api/teacher/attendance error:", err);
    return NextResponse.json({ error: err.message || "Failed to load attendance." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const authorization = await requireApiActor(req, ["admin", "teacher"]);
  if ("response" in authorization) return authorization.response;
  const { actor } = authorization;
  const { service, dbUserId } = actor;

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid attendance request." }, { status: 400 });
  }
  const { action, records = [], term, session, class_id } = body;

  if (action !== "save_daily" && action !== "save_summary") {
    return NextResponse.json({ error: "Unknown action provided." }, { status: 400 });
  }
  if (!Array.isArray(records) || !records.length) {
    return NextResponse.json({ error: "No attendance records provided." }, { status: 400 });
  }
  if (!dbUserId) {
    return NextResponse.json({ error: "Your staff profile could not be resolved." }, { status: 403 });
  }

  try {
    const activeTerm = term ?? records[0]?.term;
    const classId = class_id ?? records[0]?.class_id;
    const sessionName = session ?? records[0]?.session;
    if (!isTermCode(activeTerm) || typeof classId !== "string" || !classId ||
        (sessionName != null && (typeof sessionName !== "string" || !sessionName))) {
      return NextResponse.json({ error: "Select a valid term, class and academic session." }, { status: 400 });
    }

    const sess = await resolveSession(service, sessionName);
    if (!sess) {
      return NextResponse.json({ error: "No academic session found." }, { status: 400 });
    }

    if (!(await canManageClass(authorization.actor, classId, sess.id))) {
      return NextResponse.json({ error: "Class teacher access required." }, { status: 403 });
    }
    if (actor.role === "teacher") {
      const { data: settings, error } = await service.from("app_settings")
        .select("current_session,current_term").limit(1).maybeSingle();
      if (error) throw error;
      if (!settings || !(await isTermEditable(sess.name, activeTerm, service, settings.current_term, settings.current_session))) {
        return NextResponse.json({ error: "This term is locked for teachers." }, { status: 403 });
      }
    }

    const studentIds = new Set<string>();
    for (const record of records) {
      if (!record || typeof record !== "object" || typeof record.student_id !== "string" ||
          !record.student_id || studentIds.has(record.student_id) ||
          (record.class_id != null && record.class_id !== classId) ||
          (record.session != null && record.session !== sess.name) ||
          (record.term != null && record.term !== activeTerm)) {
        return NextResponse.json({ error: "Provide unique students from one class, session and term." }, { status: 400 });
      }
      studentIds.add(record.student_id);
    }

    const date = records[0].date;
    if (action === "save_daily") {
      if (!isAttendanceWeekday(date) || records.some((record) => record.date !== date)) {
        return NextResponse.json({ error: "Select one attendance date from Monday through Friday." }, { status: 400 });
      }
      for (const record of records) {
        const hasAm = "am_present" in record;
        const hasPm = "pm_present" in record;
        const expectsAm = "expected_am" in record;
        const expectsPm = "expected_pm" in record;
        const validAm = (!hasAm || isMark(record.am_present)) &&
          (!expectsAm || (hasAm && isMark(record.expected_am)));
        const validPm = (!hasPm || isMark(record.pm_present)) &&
          (!expectsPm || (hasPm && isMark(record.expected_pm)));
        if ((!hasAm && !hasPm) || !validAm || !validPm) {
          return NextResponse.json({ error: "Provide valid attendance marks and the saved value for each edited session." }, { status: 400 });
        }
        if (hasAm !== expectsAm || hasPm !== expectsPm) {
          return NextResponse.json({ error: "Reload attendance and review the marks before saving from this tab." }, { status: 409 });
        }
      }
    } else {
      for (const record of records) {
        const expected = "expected_opened" in record || "expected_present" in record;
        const validExpected = (record.expected_opened === null && record.expected_present === null) ||
          (isSessionCount(record.expected_opened) && isSessionCount(record.expected_present));
        if (!expected) {
          return NextResponse.json({ error: "Reload attendance and review the term totals before saving from this tab." }, { status: 409 });
        }
        if (!isSessionCount(record.times_opened) || record.times_opened > 250 ||
            !isSessionCount(record.times_present) || record.times_present > record.times_opened ||
            !validExpected) {
          return NextResponse.json({ error: "Enter valid whole numbers for sessions opened and present." }, { status: 400 });
        }
      }
    }

    const roster = await loadEnrollments(service, classId, sess.id, sess.is_current);
    const enrollmentByStudent = new Map(roster.map((student) => [student.studentId, student.enrollmentId]));
    const rows = records.map((record) => ({ record, enrollmentId: enrollmentByStudent.get(record.student_id) }));
    if (rows.some((row) => !row.enrollmentId)) {
      return NextResponse.json({ error: "Every student must belong to this class for the selected session." }, { status: 400 });
    }

    const scope = {
      p_term: activeTerm,
      p_session_id: sess.id,
      p_class_id: classId,
      p_teacher: actor.role === "teacher",
    };
    if (action === "save_daily") {
      const { error } = await service.rpc("save_attendance_day", {
        ...scope,
        p_date: date,
        p_recorded_by: dbUserId,
        p_records: rows.map(({ record, enrollmentId }) => ({
          enrollment_id: enrollmentId,
          am_present: record.am_present,
          pm_present: record.pm_present,
          expected_am: record.expected_am,
          expected_pm: record.expected_pm,
        })),
      });
      if (error) return saveError(error);
      return NextResponse.json({ ok: true, count: rows.length });
    }

    const { error } = await service.rpc("save_manual_attendance", {
      ...scope,
      p_records: rows.map(({ record, enrollmentId }) => ({
        enrollment_id: enrollmentId,
        times_opened: record.times_opened,
        times_present: record.times_present,
        expected_opened: record.expected_opened,
        expected_present: record.expected_present,
      })),
    });
    if (error) return saveError(error);
    return NextResponse.json({ ok: true, count: rows.length });
  } catch (err: any) {
    console.error("POST /api/teacher/attendance error:", err);
    return NextResponse.json({ error: err.message || "Failed to save attendance." }, { status: 500 });
  }
}
