import type { NextRequest } from "next/server";
import {
  conversationsGet,
  conversationsPost,
} from "../../../server/chat-next-adapter.ts";
export function GET(request: NextRequest) {
  return conversationsGet(request);
}
export function POST(request: NextRequest) {
  return conversationsPost(request);
}
