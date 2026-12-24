import type { NextRequest } from "next/server";
import {
  experimentRunsGet,
  experimentRunsPost,
} from "../../../server/evaluation-next-adapter.ts";

export async function GET(request: NextRequest) {
  return experimentRunsGet(request);
}

export async function POST(request: NextRequest) {
  return experimentRunsPost(request);
}
