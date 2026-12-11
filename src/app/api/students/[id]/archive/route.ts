import type { NextRequest } from "next/server";
import { studentArchivePost } from "../../../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/students/[id]/archive">,
) {
  const { id } = await context.params;
  return studentArchivePost(request, id);
}
