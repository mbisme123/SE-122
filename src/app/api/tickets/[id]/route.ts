import type { NextRequest } from "next/server";
import {
  ticketGet,
  ticketPatch,
} from "../../../../server/ticket-next-adapter.ts";

export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/tickets/[id]">,
) {
  const { id } = await ctx.params;
  return ticketGet(request, id);
}

export async function PATCH(
  request: NextRequest,
  ctx: RouteContext<"/api/tickets/[id]">,
) {
  const { id } = await ctx.params;
  return ticketPatch(request, id);
}
