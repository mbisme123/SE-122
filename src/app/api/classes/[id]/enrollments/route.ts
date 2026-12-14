import type { NextRequest } from "next/server";
import { classEnrollmentsPost } from "../../../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/classes/[id]/enrollments">,
) {
  const { id } = await context.params;
  return classEnrollmentsPost(request, id);
}
