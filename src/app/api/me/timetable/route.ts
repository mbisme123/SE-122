import type { NextRequest } from "next/server";
import { myTimetableGet } from "../../../../server/timetable-next-adapter.ts";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return myTimetableGet(request);
}
