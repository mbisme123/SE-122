import type { NextRequest } from "next/server";
import { gradebookStudentVoidPost } from "../../../../../../../../../server/grades-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/gradebooks/[classId]/terms/[term]/students/[studentId]/voids">,
) {
  const { classId, term, studentId } = await context.params;
  return gradebookStudentVoidPost(request, classId, term, studentId);
}
