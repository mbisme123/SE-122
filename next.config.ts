import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  distDir:
    process.env.DOAN2_E2E_PORT !== "3000" &&
    /^[1-9][0-9]{3,4}$/.test(process.env.DOAN2_E2E_PORT ?? "")
      ? `.data/e2e-next-${process.env.DOAN2_E2E_PORT}`
      : ".next",
  serverExternalPackages: ["chromadb", "pdfjs-dist", "sharp"],
  logging: { incomingRequests: { ignore: [/^\/auth\//] } },
  async headers() {
    return [
      {
        source: "/account",
        headers: [{ key: "Cache-Control", value: "private, no-store" }],
      },
    ];
  },
};

export default nextConfig;
