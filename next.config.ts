import type { NextConfig } from "next";
import { NO_STORE, SECURITY_HEADERS } from "./src/lib/http";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      { source: "/api/:path*", headers: [{ key: "Cache-Control", value: NO_STORE }] },
    ];
  },
};

export default nextConfig;
