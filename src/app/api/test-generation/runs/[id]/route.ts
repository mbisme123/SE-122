import type { NextRequest } from "next/server";
import {
  runGet,
  runDelete,
} from "../../../../../server/test-generation-next-adapter.ts";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/test-generation/runs/[id]">,
) {
  const { id } = await ctx.params;
  return runGet(request, id);
}

export async function DELETE(
  request: NextRequest,
  ctx: RouteContext<"/api/test-generation/runs/[id]">,
) {
  const { id } = await ctx.params;
  return runDelete(request, id);
}
