import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyRawScores } from "./gradingEngine";
import { buildClassReports } from "./reportBuilder";

type Row = Record<string, unknown>;

function fixture(opened = 5) {
  const students = ["recorded", "manual", "blank"].map((id) => ({
    id, name: id, class_id: "class-1", admission_no: id,
  }));
  const record = { enrollment_id: "enrolled-recorded", term: "term1" };
  const tables: Record<string, Row[]> = {
    classes: [{ id: "class-1", name: "JSS 1", level: "junior", subject_group_code: "jss" }],
    academic_sessions: [{ id: "session-1", name: "test-session" }],
    app_settings: [{ current_session: "test-session" }],
    subject_group_subjects: [{
      group_code: "jss", subject_id: "subject-1", credit_unit: 1, subjects: { name: "Math" },
    }],
    students,
    student_enrollments: students.map((student) => ({
      id: "enrolled-" + student.id, student_id: student.id, academic_session_id: "session-1",
    })),
    student_subject_optouts: [],
    results: students.map((student) => ({
      id: "scores-" + student.id, student_id: student.id, subject_id: "subject-1", status: "approved",
      session: "test-session", term: "term1", score_breakdown: { ...emptyRawScores(), exam: 50 },
    })),
    academic_terms: [{
      academic_session_id: "session-1", term_code: "term1", school_days: opened, school_days_managed: true,
    }],
    attendance_records: [
      { ...record, date: "2026-12-04", am_present: false, pm_present: false },
      { ...record, date: "2026-12-05", am_present: true, pm_present: true },
      { ...record, date: "2026-12-07", am_present: true, pm_present: true },
      { ...record, date: "2026-12-08", am_present: null, pm_present: true },
      { ...record, date: "2026-12-09", am_present: true, pm_present: true, term: "term2" },
    ],
    attendance_summaries: [
      { ...record, times_opened: opened, times_present: 0 },
      { ...record, enrollment_id: "enrolled-manual", times_opened: opened, times_present: 2 },
    ],
    student_evaluations: [],
    signatures: [],
  };
  const failures = new Set<string>();
  const service = { from(table: string) {
    assert.ok(table in tables, table);
    let rows = tables[table];
    const result = (data: Row | Row[] | null) => failures.has(table)
      ? { data: null, error: { message: table + " unavailable" } }
      : { data, error: null };
    const query = {
      select() { return query; },
      eq(key: string, value: unknown) { rows = rows.filter((row) => row[key] === value); return query; },
      in(key: string, values: unknown[]) { rows = rows.filter((row) => values.includes(row[key])); return query; },
      range(start: number, end: number) { rows = rows.slice(start, end + 1); return query; },
      limit(n: number) { rows = rows.slice(0, n); return query; },
      order() { return query; },
      maybeSingle: async () => result(rows[0] ?? null),
      then(resolve: (value: unknown) => unknown) { return Promise.resolve(result(rows)).then(resolve); },
    };
    return query;
  } };
  return { service, failures, tables };
}

const options = { classId: "class-1", session: "test-session", term: "term1", milestone: "TR" } as const;

test("terminal reports use saved weekday sessions and preserve summary-only attendance", async () => {
  const { service } = fixture();
  const build = await buildClassReports(service, options);
  const attendance = new Map(build.reports.map((report) => [report.student.id, report.attendance]));
  assert.deepEqual(attendance.get("recorded"), { opened: 5, present: 3, absent: 2, unit: "sessions" });
  assert.deepEqual(attendance.get("manual"), { opened: 5, present: 2, absent: 3, unit: "sessions" });
  assert.equal(attendance.get("blank"), null);
});

test("attendance over the configured term total blocks publication", async () => {
  const { service } = fixture(4);
  const build = await buildClassReports(service, options);
  const issue = build.issues.find((issue) => issue.code === "attendance_exceeds_opened");
  assert.equal(issue?.level, "block");
  assert.ok(issue.details.includes("recorded"));
  assert.match(issue.message, /5 recorded AM\/PM attendance sessions, including absences/);
  assert.match(issue.message, /Academic Setup lists 4 sessions opened/);
  assert.equal(build.reports.find((report) => report.student.id === "recorded")?.attendance?.present, 3);
});

test("publication reports the class-wide overage when individual students fit the term total", async () => {
  const { service, tables } = fixture(2);
  tables.attendance_records = [
    { enrollment_id: "enrolled-recorded", term: "term1", date: "2026-12-07", am_present: true, pm_present: false },
    { enrollment_id: "enrolled-manual", term: "term1", date: "2026-12-08", am_present: true, pm_present: null },
  ];
  const build = await buildClassReports(service, options);
  const issue = build.issues.find((item) => item.code === "attendance_exceeds_opened");
  assert.equal(issue?.level, "block");
  assert.deepEqual(issue.details, []);
  assert.match(issue.message, /3 recorded AM\/PM attendance sessions/);
  assert.match(issue.message, /Academic Setup lists 2 sessions opened/);
});

test("reports warn about daily marks missing from a recorded class session", async () => {
  const { service, tables } = fixture(8);
  tables.attendance_records.push({
    enrollment_id: "enrolled-manual", term: "term1", date: "2026-12-08", am_present: true, pm_present: null,
  });

  const build = await buildClassReports(service, options);
  const warning = build.issues.find((issue) => issue.code === "incomplete_daily_attendance");
  assert.equal(warning?.level, "warn");
  assert.ok(warning?.details.includes("recorded"));
});

test("a failed attendance query fails report generation", async () => {
  const { service, failures } = fixture();
  for (const table of ["attendance_summaries", "attendance_records", "academic_terms"]) {
    failures.add(table);
    await assert.rejects(buildClassReports(service, options), { message: table + " unavailable" });
    failures.delete(table);
  }
});
