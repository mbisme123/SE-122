import type { NextRequest } from "next/server";
import { experimentRunCancelPost } from "../../../../../server/evaluation-next-adapter.ts";

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/experiment-runs/[id]/cancellations">,
) {
  const { id } = await ctx.params;
  return experimentRunCancelPost(request, id);
}
