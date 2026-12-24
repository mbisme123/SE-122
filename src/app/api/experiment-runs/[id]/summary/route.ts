import type { NextRequest } from "next/server";
import { experimentRunSummaryGet } from "../../../../../server/evaluation-next-adapter.ts";

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/experiment-runs/[id]/summary">,
) {
  const { id } = await ctx.params;
  return experimentRunSummaryGet(request, id);
}
