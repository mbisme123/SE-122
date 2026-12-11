import type { NextRequest } from "next/server";
import { classRosterImportConfirmPost } from "../../../../../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/classes/[id]/roster-imports/[importId]/confirmations">,
) {
  const { id, importId } = await context.params;
  return classRosterImportConfirmPost(request, id, importId);
}
