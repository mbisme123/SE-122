import type { NextRequest } from "next/server";
import { stepPost } from "../../../../../../server/test-generation-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/test-generation/runs/[id]/steps">,
) {
  const { id } = await ctx.params;
  return stepPost(request, id);
}
