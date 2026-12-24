import type { NextRequest } from "next/server";
import {
  testResultGradingsGet,
  testResultGradingsPost,
} from "../../../../../server/evaluation-next-adapter.ts";

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/test-results/[id]/gradings">,
) {
  const { id } = await ctx.params;
  return testResultGradingsGet(request, id);
}

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/test-results/[id]/gradings">,
) {
  const { id } = await ctx.params;
  return testResultGradingsPost(request, id);
}
