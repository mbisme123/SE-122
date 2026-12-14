import type { NextRequest } from "next/server";
import {
  studentsGet,
  studentsPost,
} from "../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export function GET(request: NextRequest) {
  return studentsGet(request);
}

export function POST(request: NextRequest) {
  return studentsPost(request);
}
