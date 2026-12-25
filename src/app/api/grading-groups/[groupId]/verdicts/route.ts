import type { NextRequest } from "next/server";
import { blindGradingGroupVerdictsPost } from "../../../../../server/evaluation-next-adapter.ts";

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/grading-groups/[groupId]/verdicts">,
) {
  const { groupId } = await ctx.params;
  return blindGradingGroupVerdictsPost(request, groupId);
}
