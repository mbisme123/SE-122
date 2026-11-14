import type { NextRequest } from "next/server";
import { documentVersionsPost } from "../../../../../server/knowledge-next-adapter.ts";

export const runtime = "nodejs";
export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/documents/[id]/versions">,
) {
  const { id } = await context.params;
  return documentVersionsPost(request, id);
}
