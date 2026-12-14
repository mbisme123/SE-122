import type { NextRequest } from "next/server";
import { classRosterImportsPost } from "../../../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/classes/[id]/roster-imports">,
) {
  const { id } = await context.params;
  return classRosterImportsPost(request, id);
}
