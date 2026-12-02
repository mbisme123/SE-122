import type { NextRequest } from "next/server";
import {
  ticketsGet,
  ticketsPost,
} from "../../../server/ticket-next-adapter.ts";

export async function GET(request: NextRequest) {
  return ticketsGet(request);
}

export async function POST(request: NextRequest) {
  return ticketsPost(request);
}
