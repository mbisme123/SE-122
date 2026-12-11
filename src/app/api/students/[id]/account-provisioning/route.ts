import type { NextRequest } from "next/server";
import { studentAccountProvisioningPost } from "../../../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/students/[id]/account-provisioning">,
) {
  const { id } = await context.params;
  return studentAccountProvisioningPost(request, id);
}
