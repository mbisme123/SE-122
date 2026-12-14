import type { NextRequest } from "next/server";
import { ticketReplyPreviewPost } from "../../../../../server/ticket-next-adapter.ts";

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/tickets/[id]/reply-previews">,
) {
  const { id } = await ctx.params;
  return ticketReplyPreviewPost(request, id);
}
