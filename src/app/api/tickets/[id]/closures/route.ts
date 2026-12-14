import type { NextRequest } from "next/server";
import { ticketClosurePost } from "../../../../../server/ticket-next-adapter.ts";

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/tickets/[id]/closures">,
) {
  const { id } = await ctx.params;
  return ticketClosurePost(request, id);
}
