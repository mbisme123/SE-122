import type { NextRequest } from "next/server";
import { experimentRunResultsGet } from "../../../../../server/evaluation-next-adapter.ts";

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/experiment-runs/[id]/results">,
) {
  const { id } = await ctx.params;
  return experimentRunResultsGet(request, id);
}
