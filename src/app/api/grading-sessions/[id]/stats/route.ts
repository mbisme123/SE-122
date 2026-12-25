import type { NextRequest } from "next/server";
import { blindGradingSessionStatsGet } from "../../../../../server/evaluation-next-adapter.ts";

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/grading-sessions/[id]/stats">,
) {
  const { id } = await ctx.params;
  return blindGradingSessionStatsGet(request, id);
}
