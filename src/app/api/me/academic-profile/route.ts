import type { NextRequest } from "next/server";
import { academicProfileGet } from "../../../../server/academic-next-adapter.ts";

export const runtime = "nodejs";

export function GET(request: NextRequest) {
  return academicProfileGet(request);
}
