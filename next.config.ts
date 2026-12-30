import type { NextConfig } from "next";

// Keep old bookmarks on current pages. Next forwards the request's query string.
export const REDIRECTS = [
  { source: "/classic", destination: "/" },
  { source: "/ci", destination: "/history" },
  { source: "/v2", destination: "/" },
  { source: "/v2/limits", destination: "/" },
  { source: "/v2/efficiency", destination: "/history" },
  { source: "/v2/work", destination: "/history" },
  { source: "/v2/ci", destination: "/history" },
  { source: "/v2/quality", destination: "/" },
  { source: "/v2/power", destination: "/devices" },
  { source: "/v2/data", destination: "/devices" },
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
