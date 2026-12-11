import type { NextRequest } from "next/server";
import { studentImportsPost } from "../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export function POST(request: NextRequest) {
  return studentImportsPost(request);
}
