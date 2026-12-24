import type { NextRequest } from "next/server";
import {
  testSuiteVersionsGet,
  testSuiteVersionsPost,
} from "../../../server/evaluation-next-adapter.ts";

export async function GET(request: NextRequest) {
  return testSuiteVersionsGet(request);
}

export async function POST(request: NextRequest) {
  return testSuiteVersionsPost(request);
}
