import { ImageResponse } from "next/og";

/** The "T" tile used for the home-screen icons; px is the square edge, fontSize the letter height. */
export function appIcon(px: number, fontSize: number) {
  return new ImageResponse(
    (
      <div style={{ display: "flex", width: "100%", height: "100%", alignItems: "center", justifyContent: "center", background: "#0d1015", color: "#fff", fontSize, fontWeight: 700 }}>
        T
      </div>
    ),
    { width: px, height: px },
  );
}
