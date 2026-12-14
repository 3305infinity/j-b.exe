import { cn } from "@/lib/utils";

/*
 * No eyebrow.
 *
 * Every section used to open with a small pill — "Categories", "Explore",
 * "How it works" — matching the one above the hero headline. Ten of them
 * down one page is a lot of furniture saying very little: the heading
 * underneath already names the section, so the pill repeated it in
 * smaller type. The `eyebrow` and `icon` props went with it rather than
 * being left as dead parameters callers keep filling in.
 */
export function SectionHeading({
  title,
  description,
  align = "left",
  className,
}: {
  title: React.ReactNode;
  description?: string;
  align?: "left" | "center";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "max-w-[620px]",
        align === "center" && "mx-auto text-center",
        className,
      )}
    >
      {/*
        The display serif. Weight stays at 400 — Instrument Serif has no
        bold, and faking one with a synthetic weight is exactly the kind
        of detail that makes type look machine-set.
      */}
      <h2 className="font-display text-[clamp(32px,4vw,52px)] font-normal leading-[1.06] tracking-[-0.02em] text-foreground">
        {title}
      </h2>

      {description && (
        <p className="mt-3.5 text-[15.5px] leading-relaxed text-muted">
          {description}
        </p>
      )}
    </div>
  );
}
