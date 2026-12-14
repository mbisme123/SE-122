import type { NextRequest } from "next/server";
import { classEnrollmentRemovalPost } from "../../../../../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/classes/[id]/enrollments/[studentId]/removals">,
) {
  const { id, studentId } = await context.params;
  return classEnrollmentRemovalPost(request, id, studentId);
}
