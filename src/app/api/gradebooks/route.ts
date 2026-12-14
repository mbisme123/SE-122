import type { NextRequest } from "next/server";
import { gradebooksGet } from "../../../server/grades-next-adapter.ts";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return gradebooksGet(request);
}
