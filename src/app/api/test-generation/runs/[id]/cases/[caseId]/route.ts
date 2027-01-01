import type { NextRequest } from "next/server";
import {
  caseDelete,
  casePatch,
} from "../../../../../../../server/test-generation-next-adapter.ts";

export const runtime = "nodejs";

export async function PATCH(
  request: NextRequest,
  ctx: RouteContext<"/api/test-generation/runs/[id]/cases/[caseId]">,
) {
  const { id, caseId } = await ctx.params;
  return casePatch(request, id, caseId);
}

export async function DELETE(
  request: NextRequest,
  ctx: RouteContext<"/api/test-generation/runs/[id]/cases/[caseId]">,
) {
  const { id, caseId } = await ctx.params;
  return caseDelete(request, id, caseId);
}
