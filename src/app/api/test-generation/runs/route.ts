import type { NextRequest } from "next/server";
import {
  runsGet,
  runsPost,
} from "../../../../server/test-generation-next-adapter.ts";

export const runtime = "nodejs";

export function GET(request: NextRequest) {
  return runsGet(request);
}

export function POST(request: NextRequest) {
  return runsPost(request);
}
