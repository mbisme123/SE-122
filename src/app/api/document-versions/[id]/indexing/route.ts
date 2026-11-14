import type { NextRequest } from "next/server";
import { documentIndexingPost } from "../../../../../server/knowledge-next-adapter.ts";

export const runtime = "nodejs";
export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/document-versions/[id]/indexing">,
) {
  const { id } = await context.params;
  return documentIndexingPost(request, id);
}
