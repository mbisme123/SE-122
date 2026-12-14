import type { NextRequest } from "next/server";
import { ticketReplyDraftPost } from "../../../../../server/ticket-next-adapter.ts";

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/tickets/[id]/reply-drafts">,
) {
  const { id } = await ctx.params;
  return ticketReplyDraftPost(request, id);
}
