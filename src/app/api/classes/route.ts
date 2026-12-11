import type { NextRequest } from "next/server";
import { classesGet } from "../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return classesGet(request);
}
