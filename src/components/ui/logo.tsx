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

      {/* J */}
      <path
        d="M30 24h22v48c0 14.5-9.5 24-23.5 24C16 96 7 88 4 76l20-6c1 5 3.5 7.5 7 7.5 3.5 0 5-2.5 5-7.5V24z"
        fill="currentColor"
        transform="translate(14 0)"
      />

      {/* B */}
      <path
        d="M68 24h26c14 0 23 7 23 18 0 6.5-3.5 11.5-9 14.5 7 2.5 11.5 8 11.5 15.5 0 12-9.5 20-25 20H68V24zm21 28c4.5 0 7-2 7-5.5s-2.5-5.5-7-5.5h-1v11h1zm2 27c5 0 7.5-2 7.5-6s-2.5-6-7.5-6h-3v12h3z"
        fill="currentColor"
      />

      {/* The asterisk, on top of both letters — it belongs to the name. */}
      <g fill="var(--brand, #7c4dff)">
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
    </svg>
  );
}

/**
 * The asterisk alone.
 *
 * At the ~32px a navigation tile gives you, three glyphs become mud — and
 * the wordmark sitting immediately beside it already says "J*B Finder", so
 * repeating the letters there is redundant as well as illegible. The
 * asterisk is the distinctive part of the name and survives the size.
 *
 * The full `Logo` is still what the tab icon and any large placement use.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" className={cn("shrink-0", className)}>
      <g fill="currentColor">
        <rect x="6" y="18" width="36" height="11" rx="2" />
        <rect
          x="18.5"
          y="6"
          width="11"
          height="36"
          rx="2"
          transform="rotate(45 24 24)"
        />
        <rect
          x="18.5"
          y="6"
          width="11"
          height="36"
          rx="2"
          transform="rotate(-45 24 24)"
        />
      </g>
    </svg>
  );
}

/** The mark in its rounded tile, as it appears in navigation. */
export function LogoTile({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center rounded-lg bg-gradient-to-br from-brand-sky to-brand-violet shadow-[0_8px_20px_-8px_var(--brand)]",
        className,
      )}
    >
      <LogoMark className="size-[58%] text-white" />
    </span>
  );
}
