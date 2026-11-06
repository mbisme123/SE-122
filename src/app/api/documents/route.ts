import {
  documentsGet,
  documentsPost,
} from "../../../server/knowledge-next-adapter.ts";

export const runtime = "nodejs";
export const GET = documentsGet;
export const POST = documentsPost;
