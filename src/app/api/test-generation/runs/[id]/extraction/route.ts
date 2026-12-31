import type { NextRequest } from "next/server";
import { extractionPost } from "../../../../../../server/test-generation-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/test-generation/runs/[id]/extraction">,
) {
  const { id } = await ctx.params;
  return extractionPost(request, id);
}
