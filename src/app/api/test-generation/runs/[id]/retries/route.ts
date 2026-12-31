import type { NextRequest } from "next/server";
import { retriesPost } from "../../../../../../server/test-generation-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/test-generation/runs/[id]/retries">,
) {
  const { id } = await ctx.params;
  return retriesPost(request, id);
}
