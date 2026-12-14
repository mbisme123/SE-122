import type { NextRequest } from "next/server";
import { gradebookImportConfirmPost } from "../../../../../../../../../server/grades-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/gradebooks/[classId]/terms/[term]/imports/[importId]/confirmations">,
) {
  const { classId, term, importId } = await context.params;
  return gradebookImportConfirmPost(request, classId, term, importId);
}
