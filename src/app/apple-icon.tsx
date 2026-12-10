import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ImageResponse } from "next/og";

/**
 * The home-screen icon, for iOS and anything else that asks for
 * `apple-touch-icon`.
 *
 * Generated rather than committed as a binary, and generated *from*
 * `icon.svg` rather than from a second copy of the artwork. Next only
 * accepts `.jpg`, `.jpeg` or `.png` for a static `apple-icon`, so an SVG
 * cannot simply be dropped in — but a `.tsx` route may produce the PNG at
 * build time, which is what this does.
 *
 * Reading the file keeps the number of places the mark is drawn at two:
 * the component for the app, and `icon.svg` for everything resolved by
 * file convention. A third hand-maintained copy would eventually disagree
 * with the other two, and an icon that differs by placement is the exact
 * problem this is here to avoid.
 */
export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  const svg = readFileSync(join(process.cwd(), "src/app/icon.svg"), "utf8");
  const source = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

  return new ImageResponse(
    (
      <div
        style={{
          display: "flex",
          width: "100%",
          height: "100%",
          alignItems: "center",
          justifyContent: "center",
          // The plate is drawn inside the SVG, but iOS composites its own
          // rounded mask over whatever it is given; matching the plate
          // colour here keeps the corners from showing white.
          background: "#1a0b2e",
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={source} width={size.width} height={size.height} alt="" />
      </div>
    ),
    size,
  );
}
