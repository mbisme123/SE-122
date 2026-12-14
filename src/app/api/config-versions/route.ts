import type { NextRequest } from "next/server";
import {
  configVersionsGet,
  configVersionsPost,
} from "../../../server/evaluation-next-adapter.ts";

export async function GET(request: NextRequest) {
  return configVersionsGet(request);
}

export async function POST(request: NextRequest) {
  return configVersionsPost(request);
}
