import type { NextRequest } from "next/server";
import { gradebookStudentPatch } from "../../../../../../../../server/grades-next-adapter.ts";

export const runtime = "nodejs";

export async function PATCH(
  request: NextRequest,
  context: RouteContext<"/api/gradebooks/[classId]/terms/[term]/students/[studentId]">,
) {
  const { classId, term, studentId } = await context.params;
  return gradebookStudentPatch(request, classId, term, studentId);
}
