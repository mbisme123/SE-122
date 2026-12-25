import type { NextRequest } from "next/server";
import { blindGradingSessionGet } from "../../../../server/evaluation-next-adapter.ts";

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/grading-sessions/[id]">,
) {
  const { id } = await ctx.params;
  return blindGradingSessionGet(request, id);
}
