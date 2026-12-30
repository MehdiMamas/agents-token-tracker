import type { MetadataRoute } from "next";

const ink = "#0d1015";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Agent Token Tracker",
    short_name: "Tokens",
    start_url: "/",
    scope: "/",
    display: "standalone",
    theme_color: ink,
    background_color: ink,
    icons: [
      { src: "/icon", sizes: "512x512", type: "image/png" },
      { src: "/apple-icon", sizes: "180x180", type: "image/png" },
    ],
  };
}
