import type { NextRequest } from "next/server";
import {
  blindGradingSessionsGet,
  blindGradingSessionsPost,
} from "../../../server/evaluation-next-adapter.ts";

export async function GET(request: NextRequest) {
  return blindGradingSessionsGet(request);
}

export async function POST(request: NextRequest) {
  return blindGradingSessionsPost(request);
}
