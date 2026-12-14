import type { NextRequest } from "next/server";
import { classHomeroomTeacherPut } from "../../../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export async function PUT(
  request: NextRequest,
  context: RouteContext<"/api/classes/[id]/homeroom-teacher">,
) {
  const { id } = await context.params;
  return classHomeroomTeacherPut(request, id);
}
