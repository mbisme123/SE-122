import type { NextRequest } from "next/server";
import { ticketSubmissionPost } from "../../../../../server/ticket-next-adapter.ts";

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/tickets/[id]/submissions">,
) {
  const { id } = await ctx.params;
  return ticketSubmissionPost(request, id);
}
