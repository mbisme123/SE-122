import type { NextRequest } from "next/server";
import { testSuiteVersionFreezePost } from "../../../../../server/evaluation-next-adapter.ts";

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/test-suite-versions/[id]/freezes">,
) {
  const { id } = await ctx.params;
  return testSuiteVersionFreezePost(request, id);
}
