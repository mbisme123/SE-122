import type { NextRequest } from "next/server";
import { studentTranscriptGet } from "../../../../server/grades-next-adapter.ts";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return studentTranscriptGet(request);
}
