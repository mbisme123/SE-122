import type { NextRequest } from "next/server";
import { studentArchiveKeycloakRetryPost } from "../../../../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/students/[id]/archive/keycloak-retries">,
) {
  const { id } = await context.params;
  return studentArchiveKeycloakRetryPost(request, id);
}
