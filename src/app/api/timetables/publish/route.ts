import type { NextRequest } from "next/server";
import { timetablesPublishPost } from "../../../../server/timetable-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  return timetablesPublishPost(request);
}
