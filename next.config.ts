import type { NextConfig } from "next";

const config: NextConfig = {
  // sql.js loads its WebAssembly binary from disk; keep it out of the bundle.
  serverExternalPackages: ["sql.js"],
  // Ship the dummy source files and the wasm with every API function.
  outputFileTracingIncludes: {
    "/api/**": ["./data/sources/**/*", "./node_modules/sql.js/dist/sql-wasm.wasm"],
  },
  poweredByHeader: false,
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "no-referrer" },
      ],
    }];
  },
};

export default config;
