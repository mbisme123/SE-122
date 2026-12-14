import type { NextRequest } from "next/server";
import { studentImportRowAvatarGet } from "../../../../../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/student-imports/[id]/rows/[rowNumber]/avatar">,
) {
  const { id, rowNumber } = await context.params;
  return studentImportRowAvatarGet(request, id, rowNumber);
}
