import { ApiActor, requireTeacherAssignment } from "@/lib/apiAuth";

/** Resolves the students.id row for the signed-in student actor. */
export async function resolveStudentRecord(actor: ApiActor) {
  // Prefer the Supabase auth ID, then fall back to the linked users.id.
  // Query separately so duplicate legacy mappings cannot make the selected
  // student depend on an unordered .limit(1) result.
  const ids = Array.from(new Set([actor.authId, actor.dbUserId].filter(Boolean))) as string[];

  for (const userId of ids) {
    const { data, error } = await actor.service
      .from("students")
      .select("id, name, admission_no, class_id")
      .eq("user_id", userId)
      .limit(1)
      .maybeSingle();

    if (error) throw new Error("Could not resolve the signed-in student's profile.");
    if (data) return data as { id: string; name: string; admission_no: string; class_id: string };
  }

  return null;
}

/** Admin, the exam's creator, or a teacher currently assigned to its class/subject may manage it. */
export async function canManageExam(
  actor: ApiActor,
  exam: { created_by: string; class_id: string; subject_id: string; academic_session_id?: string | null }
): Promise<boolean> {
  if (actor.role === "admin") return true;
  if (actor.role !== "teacher") return false;
  if (actor.dbUserId && exam.created_by === actor.dbUserId) return true;
  return requireTeacherAssignment(actor, exam.class_id, exam.subject_id, exam.academic_session_id || undefined);
}
