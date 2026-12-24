import type { NextRequest } from "next/server";
import { experimentRunGet } from "../../../../server/evaluation-next-adapter.ts";

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/experiment-runs/[id]">,
) {
  const { id } = await ctx.params;
  return experimentRunGet(request, id);
}
