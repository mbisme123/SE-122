import type { NextRequest } from "next/server";
import { studentPatch } from "../../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export async function PATCH(
  request: NextRequest,
  context: RouteContext<"/api/students/[id]">,
) {
  const { id } = await context.params;
  return studentPatch(request, id);
}
