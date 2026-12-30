import type { NextConfig } from "next";

// Old URLs keep working. Next appends the request's query string before the "#fragment" of a destination.
export const REDIRECTS = [
  { source: "/classic", destination: "/" },
  { source: "/ci", destination: "/spend#cost-by-source" },
  { source: "/v2", destination: "/" },
  { source: "/v2/limits", destination: "/" },
  { source: "/v2/efficiency", destination: "/spend#efficiency" },
  { source: "/v2/work", destination: "/spend#sessions" },
  { source: "/v2/ci", destination: "/spend#cost-by-source" },
  { source: "/v2/quality", destination: "/quality" },
  { source: "/v2/power", destination: "/machines" },
  { source: "/v2/data", destination: "/machines" },
] as const;

const nextConfig: NextConfig = {
  // The local host (host/tt_host.py) ships a self-contained server; Vercel builds stay as they were.
  ...(process.env.TT_STANDALONE === "1" ? { output: "standalone" as const, outputFileTracingRoot: import.meta.dirname } : {}),
  // scripts/pack-npm.mjs: a self-contained server for the npm package
  ...(process.env.CTT_STANDALONE ? { output: "standalone" as const, images: { unoptimized: true } } : {}),
  async redirects() {
    return REDIRECTS.map((r) => ({ ...r, permanent: false }));
  },
  // On its owner's PC the npm package asks for no password, so no other page may show it in a frame.
  async headers() {
    return process.env.CTT_STANDALONE ? [{ source: "/:path*", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] }] : [];
  },
};

export default nextConfig;
