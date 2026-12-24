import type { NextRequest } from "next/server";
import { experimentRunExportGet } from "../../../../../server/evaluation-next-adapter.ts";

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/experiment-runs/[id]/exports">,
) {
  const { id } = await ctx.params;
  return experimentRunExportGet(request, id);
}
