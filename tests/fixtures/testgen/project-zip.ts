import { makeZip, type Entry } from "./zip.ts";

const borrow = [
  "export function canBorrow(held: number): boolean {",
  "  return held < 5;",
  "}",
  "",
].join("\n");

const fees = [
  "def late_fee(days):",
  "    if days <= 0:",
  "        return 0",
  "    return min(days * 2000, 100000)",
  "",
].join("\n");

const config = [
  "// Cấu hình thử nghiệm.",
  'export const API_TOKEN = "tok_fixture_zip_1a2b3c4d5e";',
  "",
].join("\n");

/** A small library project, with the things a real one also carries. */
export function makeProjectZip(extra: readonly Entry[] = []): Uint8Array {
  return makeZip([
    { name: "thu-vien/src/muon/borrow.ts", data: borrow },
    { name: "thu-vien/src/fees.py", data: fees },
    { name: "thu-vien/config.ts", data: config },
    { name: "thu-vien/node_modules/x/index.js", data: "bỏ qua" },
    { name: "thu-vien/node_modules/x/package.json", data: "{}" },
    { name: "thu-vien/.git/config", data: "bỏ qua" },
    { name: "thu-vien/.env", data: "API_KEY=khong-duoc-doc" },
    { name: "thu-vien/logo.png", data: "bỏ qua" },
    ...extra,
  ]);
}
