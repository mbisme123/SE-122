import type { NextRequest } from "next/server";
import { ticketReplyPost } from "../../../../../server/ticket-next-adapter.ts";

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/tickets/[id]/replies">,
) {
  const { id } = await ctx.params;
  return ticketReplyPost(request, id);
}
