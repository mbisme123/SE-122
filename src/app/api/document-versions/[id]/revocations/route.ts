import type { NextRequest } from "next/server";
import { documentRevocationsPost } from "../../../../../server/knowledge-next-adapter.ts";

export const runtime = "nodejs";
export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/document-versions/[id]/revocations">,
) {
  const { id } = await context.params;
  return documentRevocationsPost(request, id);
}
