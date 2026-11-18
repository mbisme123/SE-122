import type { NextRequest } from "next/server";
import { conversationMessagesPost } from "../../../../../server/chat-next-adapter.ts";
export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/conversations/[id]/messages">,
) {
  const { id } = await ctx.params;
  return conversationMessagesPost(request, id);
}
