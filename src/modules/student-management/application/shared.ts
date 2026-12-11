import type { RequestContext } from "../../../contracts/identity.ts";
import { hasPermission } from "../../identity/public.ts";
import { StudentManagementError } from "../domain/errors.ts";

export function assertManageStudentsPermission(ctx: RequestContext): void {
  if (ctx.actor.role !== "staff" || !hasPermission(ctx, "students:manage")) {
    throw new StudentManagementError(
      "FORBIDDEN",
      "Bạn không có quyền quản lý hồ sơ học sinh.",
    );
  }
}
