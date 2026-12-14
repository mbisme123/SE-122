import type { NextRequest } from "next/server";
import { eligibilityChecksPost } from "../../../../server/academic-next-adapter.ts";

export const runtime = "nodejs";

export function POST(request: NextRequest) {
  return eligibilityChecksPost(request);
}
