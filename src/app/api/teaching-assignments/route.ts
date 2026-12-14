import type { NextRequest } from "next/server";
import {
  teachingAssignmentsGet,
  teachingAssignmentsPut,
} from "../../../server/grades-next-adapter.ts";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return teachingAssignmentsGet(request);
}

export async function PUT(request: NextRequest) {
  return teachingAssignmentsPut(request);
}
