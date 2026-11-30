import type { NextRequest } from "next/server";
import { conversationGet } from "../../../../server/chat-next-adapter.ts";
export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/conversations/[id]">,
) {
  const { id } = await ctx.params;
  return conversationGet(request, id);
}
