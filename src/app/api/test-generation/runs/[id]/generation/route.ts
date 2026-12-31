import type { NextRequest } from "next/server";
import { generationPost } from "../../../../../../server/test-generation-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/test-generation/runs/[id]/generation">,
) {
  const { id } = await ctx.params;
  return generationPost(request, id);
}
