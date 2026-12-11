import type { NextRequest } from "next/server";
import {
  studentAvatarGet,
  studentAvatarMutateBlocked,
} from "../../../../../server/student-management-next-adapter.ts";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/students/[id]/avatar">,
) {
  const { id } = await context.params;
  return studentAvatarGet(request, id);
}

export async function PUT(
  request: NextRequest,
  context: RouteContext<"/api/students/[id]/avatar">,
) {
  const { id } = await context.params;
  return studentAvatarMutateBlocked(request, id);
}

export async function PATCH(
  request: NextRequest,
  context: RouteContext<"/api/students/[id]/avatar">,
) {
  const { id } = await context.params;
  return studentAvatarMutateBlocked(request, id);
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext<"/api/students/[id]/avatar">,
) {
  const { id } = await context.params;
  return studentAvatarMutateBlocked(request, id);
}
