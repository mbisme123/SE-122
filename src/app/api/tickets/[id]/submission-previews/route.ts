import type { NextRequest } from "next/server";
import { ticketSubmissionPreviewPost } from "../../../../../server/ticket-next-adapter.ts";

export async function POST(
  request: NextRequest,
  ctx: RouteContext<"/api/tickets/[id]/submission-previews">,
) {
  const { id } = await ctx.params;
  return ticketSubmissionPreviewPost(request, id);
}
