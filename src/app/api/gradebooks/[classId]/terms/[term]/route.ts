import type { NextRequest } from "next/server";
import { gradebookTermGet } from "../../../../../../server/grades-next-adapter.ts";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/gradebooks/[classId]/terms/[term]">,
) {
  const { classId, term } = await context.params;
  return gradebookTermGet(request, classId, term);
}
