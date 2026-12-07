import type { NextConfig } from "next";

const BACKEND_URL = (process.env.BACKEND_URL ?? "http://localhost:4000").replace(/\/$/, "");

const nextConfig: NextConfig = {
  async rewrites() {
    return [{
      source: "/api/assignments/:id/answers",
      destination: `${BACKEND_URL}/api/assignments/:id/answers`,
    }, {
      source: "/backend-api/:path*",
      destination: `${BACKEND_URL}/api/:path*`,
    }];
  },
  experimental: {
    proxyClientMaxBodySize: "26mb",
  },
};

export default nextConfig;
