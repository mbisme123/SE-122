import type { NextRequest } from "next/server";
import { requirementsPatch } from "../../../../../../server/test-generation-next-adapter.ts";

export const runtime = "nodejs";

export async function PATCH(
  request: NextRequest,
  ctx: RouteContext<"/api/test-generation/runs/[id]/requirements">,
) {
  const { id } = await ctx.params;
  return requirementsPatch(request, id);
}
