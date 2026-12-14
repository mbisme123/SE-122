import type { NextRequest } from "next/server";
import { gradebookImportsPost } from "../../../../../../../server/grades-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/gradebooks/[classId]/terms/[term]/imports">,
) {
  const { classId, term } = await context.params;
  return gradebookImportsPost(request, classId, term);
}
