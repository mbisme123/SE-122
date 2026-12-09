import type { NextRequest } from "next/server";
import { configVersionFreezePost } from "../../../../../server/evaluation-next-adapter.ts";

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/config-versions/[id]/freezes">,
) {
  const { id } = await ctx.params;
  return configVersionFreezePost(request, id);
}
