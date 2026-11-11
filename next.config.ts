import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["chromadb"],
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
