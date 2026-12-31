import type { NextRequest } from "next/server";
import { exportGet } from "../../../../../../server/test-generation-next-adapter.ts";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/test-generation/runs/[id]/export">,
) {
  const { id } = await ctx.params;
  return exportGet(request, id);
}
