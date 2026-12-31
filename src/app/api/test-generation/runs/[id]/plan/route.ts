import type { NextRequest } from "next/server";
import { planPost } from "../../../../../../server/test-generation-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/test-generation/runs/[id]/plan">,
) {
  const { id } = await ctx.params;
  return planPost(request, id);
}
