import { cn } from "@/lib/utils";

/**
 * The J*B Finder mark.
 *
 * The asterisk is the brand — it is the character in the product's name, not
 * decoration — so it is drawn rather than typed. Drawing it keeps the
 * crossbar and the star locked to the same geometry at every size, which a
 * font-rendered `*` does not: it would sit high, thin and inconsistent
 * across platforms.
 *
 * `currentColor` drives the letterforms so the mark inherits whatever text
 * colour it sits in, while the asterisk keeps the brand violet in both
 * themes.
 */
/**
 * The letterforms, drawn once.
 *
 * Shared by every placement so the inline mark and the tiled mark can never
 * drift apart. The geometry is identical to `src/app/icon.svg`, which has to
 * stay a static file for Next's metadata convention — that is the one copy
 * of these paths that cannot be deduplicated, so it carries a note saying so.
 */
function LogoGlyphs({
  letterFill,
  starFill,
}: {
  letterFill: string;
  starFill: string;
}) {
  return (
    <>
      {/* J */}
      <path
        d="M30 24h22v48c0 14.5-9.5 24-23.5 24C16 96 7 88 4 76l20-6c1 5 3.5 7.5 7 7.5 3.5 0 5-2.5 5-7.5V24z"
        fill={letterFill}
        transform="translate(14 0)"
      />

      {/* B */}
      <path
        d="M68 24h26c14 0 23 7 23 18 0 6.5-3.5 11.5-9 14.5 7 2.5 11.5 8 11.5 15.5 0 12-9.5 20-25 20H68V24zm21 28c4.5 0 7-2 7-5.5s-2.5-5.5-7-5.5h-1v11h1zm2 27c5 0 7.5-2 7.5-6s-2.5-6-7.5-6h-3v12h3z"
        fill={letterFill}
      />

      {/* The asterisk, on top of both letters — it belongs to the name. */}
      <g fill={starFill}>
        <rect x="38" y="52" width="48" height="13" rx="1.5" />
        <rect
          x="55.5"
          y="34.5"
          width="13"
          height="48"
          rx="1.5"
          transform="rotate(45 62 58.5)"
        />
        <rect
          x="55.5"
          y="34.5"
          width="13"
          height="48"
          rx="1.5"
          transform="rotate(-45 62 58.5)"
        />
      </g>
    </>
  );
}

export function Logo({
  className,
  title = "J*B Finder",
}: {
  className?: string;
  /** Pass null when an adjacent wordmark already names the product. */
  title?: string | null;
}) {
  return (
    <svg
      viewBox="0 0 120 120"
      role={title ? "img" : "presentation"}
      aria-hidden={title ? undefined : true}
      className={cn("shrink-0", className)}
    >
      {title && <title>{title}</title>}
      <LogoGlyphs letterFill="currentColor" starFill="var(--brand, #7c4dff)" />
    </svg>
  );
}

/**
 * The app icon, as it appears in navigation.
 *
 * This is deliberately the *same* artwork as the browser tab icon: a dark
 * plate, white letterforms, violet asterisk. It used to be a sky-to-violet
 * gradient tile showing only the asterisk, on the reasoning that three
 * glyphs turn to mud at the ~32px a nav tile gives you. That reasoning was
 * not wrong about legibility, but it was wrong about what matters here —
 * it meant the icon in the tab and the icon in the product were two
 * different marks, which is the one thing an icon cannot afford to be.
 *
 * Drawn as SVG rather than an <img> so it stays sharp at any size and on
 * any display, and so the plate's corner radius scales with the mark
 * instead of being a fixed pixel value that only looks right at 32px.
 */
export function LogoTile({
  className,
  title = "J*B Finder",
}: {
  className?: string;
  /** Pass null when an adjacent wordmark already names the product. */
  title?: string | null;
}) {
  return (
    <svg
      viewBox="0 0 120 120"
      role={title ? "img" : "presentation"}
      aria-hidden={title ? undefined : true}
      className={cn("shrink-0", className)}
    >
      {title && <title>{title}</title>}
      <rect width="120" height="120" rx="26" fill="#1a0b2e" />
      <LogoGlyphs letterFill="#ffffff" starFill="#8b5cf6" />
    </svg>
  );
}
