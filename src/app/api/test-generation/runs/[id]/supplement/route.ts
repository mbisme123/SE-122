import type { NextRequest } from "next/server";
import { supplementPost } from "../../../../../../server/test-generation-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/test-generation/runs/[id]/supplement">,
) {
  const { id } = await ctx.params;
  return supplementPost(request, id);
}
