import type { NextRequest } from "next/server";
import { studentsBatchAccountProvisioningPost } from "../../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export function POST(request: NextRequest) {
  return studentsBatchAccountProvisioningPost(request);
}
