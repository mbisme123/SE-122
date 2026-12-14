import type { NextRequest } from "next/server";
import { classRosterGet } from "../../../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/classes/[id]/roster">,
) {
  const { id } = await context.params;
  return classRosterGet(request, id);
}
