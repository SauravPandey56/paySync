import { existsSync } from "node:fs";
import type { NextConfig } from "next";

// One .env at the repository root serves every app in development. Production sets real variables.
if (process.env.NODE_ENV === "development" && existsSync("../../.env")) process.loadEnvFile("../../.env");

const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: new URL("../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
  poweredByHeader: false,
  devIndicators: false,
  headers: async () => [{
    source: "/:path*",
    headers: [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
      ...(process.env.NODE_ENV === "production" ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }] : []),
    ],
  }],
};

export default config;
