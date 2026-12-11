import type { NextRequest } from "next/server";
import { studentImportConfirmationsPost } from "../../../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/student-imports/[id]/confirmations">,
) {
  const { id } = await context.params;
  return studentImportConfirmationsPost(request, id);
}
