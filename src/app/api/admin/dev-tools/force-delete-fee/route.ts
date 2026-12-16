import { NextRequest, NextResponse } from "next/server";
import { requireApiActor, requireDeveloper } from "@/lib/apiAuth";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: NextRequest) {
  const authorization = await requireApiActor(req, ["admin"]);
  if ("response" in authorization) return authorization.response;
  const { actor } = authorization;
  if (!actor.dbUserId || !(await requireDeveloper(actor))) {
    return NextResponse.json({ ok: false, error: "Developer access required." }, { status: 403 });
  }
  // The designated test student's UUID is server-only; a browser cannot substitute another student.
  const studentId = process.env.FINANCE_SANDBOX_STUDENT_ID?.trim() || "";
  if (!uuid.test(studentId)) {
    return NextResponse.json({ ok: false, error: "Configure the verified test student UUID in FINANCE_SANDBOX_STUDENT_ID." }, { status: 503 });
  }
  const body = await req.json().catch(() => null);
  if (typeof body?.feeId !== "string" || !uuid.test(body.feeId) || body.confirm !== "FORCE DELETE") {
    return NextResponse.json({ ok: false, error: "Select a fee structure and explicitly confirm FORCE DELETE." }, { status: 400 });
  }
  const { data, error } = await actor.service.rpc("force_delete_test_fee", {
    p_fee: body.feeId, p_student: studentId, p_actor: actor.dbUserId,
  });
  if (error) {
    console.error("Test fee force deletion failed:", error);
    return NextResponse.json({ ok: false, error: error.message }, { status: 409 });
  }
  return NextResponse.json({ ok: true, ...data });
}
