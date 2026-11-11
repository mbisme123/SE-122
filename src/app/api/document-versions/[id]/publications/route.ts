import type { NextRequest } from "next/server";
import { documentPublicationsPost } from "../../../../../server/knowledge-next-adapter.ts";

export const runtime = "nodejs";
export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/document-versions/[id]/publications">,
) {
  const { id } = await context.params;
  return documentPublicationsPost(request, id);
}
