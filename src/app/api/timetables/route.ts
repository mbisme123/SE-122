import type { NextRequest } from "next/server";
import {
  timetablesGet,
  timetablesPut,
} from "../../../server/timetable-next-adapter.ts";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return timetablesGet(request);
}

export async function PUT(request: NextRequest) {
  return timetablesPut(request);
}
