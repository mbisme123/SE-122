import type { NextRequest } from "next/server";
import { sourceGet } from "../../../../server/knowledge-next-adapter.ts";

export const runtime = "nodejs";
export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/sources/[id]">,
) {
  const { id } = await context.params;
  return sourceGet(request, id);
}
