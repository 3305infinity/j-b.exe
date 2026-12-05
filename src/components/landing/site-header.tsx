"use client";

import * as React from "react";
import { Bookmark, Compass, Menu, Moon, Sun, X } from "lucide-react";

import { useSearch } from "@/components/providers/search-provider";
import { useToast } from "@/components/providers/toast-provider";
import { useSaved } from "@/hooks/use-saved";
import { useTheme } from "@/hooks/use-theme";
import { Button } from "@/components/ui/button";
import { SITE } from "@/lib/site";
import { cn } from "@/lib/utils";

const NAV_LINKS = [
  { href: "#explore", label: "Explore" },
  { href: "#categories", label: "Categories" },
  { href: "#how-it-works", label: "How it works" },
  { href: "#board", label: "Your board" },
  { href: "#progress", label: "Progress" },
];

export function SiteHeader() {
  const [scrolled, setScrolled] = React.useState(false);
  const [menuOpen, setMenuOpen] = React.useState(false);

  const { theme, toggleTheme } = useTheme();
  const { count } = useSaved();
  const { goToResults } = useSearch();
  const { toast } = useToast();

  React.useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Lock body scroll while the mobile sheet is open.
  React.useEffect(() => {
    document.body.style.overflow = menuOpen ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [menuOpen]);

  return (
    <header
      className={cn(
        "fixed inset-x-0 top-0 z-50 transition-[background-color,border-color,backdrop-filter]",
        scrolled
          ? "border-b border-line bg-background/80 backdrop-blur-xl"
          : "border-b border-transparent",
      )}
    >
      <div className="mx-auto flex h-[72px] max-w-[1180px] items-center justify-between gap-4 px-5">
        <a
          href="#top"
          className="flex shrink-0 items-center gap-2.5 font-semibold tracking-tight text-foreground"
        >
          <span className="grid size-8 place-items-center rounded-lg bg-gradient-to-br from-brand-sky to-brand-violet shadow-[0_8px_20px_-8px_var(--brand)]">
            <Compass className="size-[18px] text-white" />
          </span>
          <span className="text-[17px]">{SITE.name}</span>
        </a>

        <nav className="hidden items-center gap-7 text-[14.5px] text-muted lg:flex">
          {NAV_LINKS.map((link) => (
            <a
              key={link.href}
              href={link.href}
              className="transition-colors hover:text-foreground"
            >
              {link.label}
            </a>
          ))}
        </nav>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
            className="grid size-9 place-items-center rounded-lg border border-line text-muted transition-colors hover:border-line-strong hover:text-foreground"
          >
            {theme === "dark" ? (
              <Sun className="size-[17px]" />
            ) : (
              <Moon className="size-[17px]" />
            )}
          </button>

          <button
            type="button"
            onClick={() =>
              toast(
                count > 0
                  ? `${count} saved ${count === 1 ? "opportunity" : "opportunities"}`
                  : "Nothing saved yet",
                count > 0
                  ? "Saved items live in your browser. My Applications will list them in a later release."
                  : "Tap the bookmark icon on any card to save it here.",
              )
            }
            aria-label={`Saved opportunities: ${count}`}
            className="relative hidden size-9 place-items-center rounded-lg border border-line text-muted transition-colors hover:border-line-strong hover:text-foreground sm:grid"
          >
            <Bookmark className="size-[17px]" />
            {count > 0 && (
              <span className="absolute -right-1.5 -top-1.5 grid min-w-[18px] animate-pop place-items-center rounded-full bg-brand px-1 text-[10px] font-bold text-white">
                {count}
              </span>
            )}
          </button>

          <Button
            size="sm"
            className="hidden sm:inline-flex"
            onClick={() => goToResults()}
          >
            Get started
          </Button>

          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            aria-expanded={menuOpen}
            className="grid size-9 place-items-center rounded-lg border border-line text-muted transition-colors hover:text-foreground lg:hidden"
          >
            {menuOpen ? <X className="size-[18px]" /> : <Menu className="size-[18px]" />}
          </button>
        </div>
      </div>

      {menuOpen && (
        <div className="animate-pop border-t border-line bg-background/95 px-5 pb-6 pt-3 backdrop-blur-xl lg:hidden">
          <nav className="flex flex-col">
            {NAV_LINKS.map((link) => (
              <a
                key={link.href}
                href={link.href}
                onClick={() => setMenuOpen(false)}
                className="border-b border-line py-3.5 text-[15px] text-muted transition-colors hover:text-foreground"
              >
                {link.label}
              </a>
            ))}
          </nav>
          <Button
            className="mt-5 w-full"
            onClick={() => {
              setMenuOpen(false);
              goToResults();
            }}
          >
            Get started
          </Button>
        </div>
      )}
    </header>
  );
}
