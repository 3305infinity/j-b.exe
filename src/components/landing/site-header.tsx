"use client";

import * as React from "react";
import Link from "next/link";
import { Bookmark, Menu, Moon, Sun } from "lucide-react";

import { usePathname } from "next/navigation";

import { useAuth } from "@/hooks/use-auth";
import { useSaved } from "@/hooks/use-saved";
import { useTheme } from "@/hooks/use-theme";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTitle, SheetContent } from "@/components/ui/dialog";
import { UserMenu } from "@/components/app/topbar";
import { LogoTile } from "@/components/ui/logo";
import { SITE } from "@/lib/site";
import { cn } from "@/lib/utils";

const NAV_LINKS = [
  { href: "#explore", label: "Explore" },
  { href: "#categories", label: "Categories" },
  { href: "#how-it-works", label: "How it works" },
  { href: "#progress", label: "Progress" },
];

export function SiteHeader() {
  const [scrolled, setScrolled] = React.useState(false);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const pathname = usePathname();

  const { theme, toggleTheme } = useTheme();
  const { count } = useSaved();
  const { isSignedIn, isLoading } = useAuth();

  React.useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  /*
   * A route change closes the menu.
   *
   * Every link inside it also closes it on the way out, so this is the
   * backstop for the ways a navigation can happen without one: the back
   * button, a redirect, a link somewhere else on the page. An overlay
   * that survives into the next route is one that nothing on that route
   * knows how to close.
   *
   * Adjusted during render rather than in an effect. React re-runs this
   * component before touching the DOM, so the menu is never painted open
   * on the new route — an effect would show one frame of it first — and
   * there is no cascading second render.
   */
  const [lastPath, setLastPath] = React.useState(pathname);
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setMenuOpen(false);
  }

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
          <LogoTile className="size-8" title={null} />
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

          {isSignedIn && (
            <Link
              href="/saved"
              aria-label={`Saved opportunities: ${count}`}
              className="relative hidden size-9 place-items-center rounded-lg border border-line text-muted transition-colors hover:border-line-strong hover:text-foreground sm:grid"
            >
              <Bookmark className="size-[17px]" />
              {count > 0 && (
                <span className="absolute -right-1.5 -top-1.5 grid min-w-[18px] animate-pop place-items-center rounded-full bg-brand px-1 text-[10px] font-bold text-white">
                  {count}
                </span>
              )}
            </Link>
          )}

          {/* Rendered only once the session resolves, so the header does not
              flash "Sign in" at somebody who is already signed in. */}
          {!isLoading &&
            (isSignedIn ? (
              // The same account menu the app uses. A signed-in visitor
              // landing here should see whose account they are in and be
              // able to reach their profile, not press a button whose
              // destination they have to guess.
              <UserMenu />
            ) : (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  className="hidden sm:inline-flex"
                  asChild
                >
                  <Link href="/login">Log in</Link>
                </Button>
                <Button size="sm" className="hidden sm:inline-flex" asChild>
                  <Link href="/signup">Sign up</Link>
                </Button>
              </>
            ))}

          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            aria-label="Open menu"
            aria-expanded={menuOpen}
            aria-haspopup="dialog"
            className="grid size-9 place-items-center rounded-lg border border-line text-muted transition-colors hover:text-foreground lg:hidden"
          >
            <Menu className="size-[18px]" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/*
        The same sheet primitive the signed-in app's mobile nav uses.

        It replaces a hand-rolled panel that was rendered inside this
        `fixed` header and locked body scroll by hand. That panel had no
        way to close except the toggle: tapping outside it did nothing,
        Escape did nothing, and the scroll lock stayed on — so once it was
        open, the page under it was unscrollable and largely untappable,
        which is what a mobile tester reported on 2026-12-22. Radix brings
        outside-click, Escape, focus trapping, focus restoration and a
        scroll lock that is actually released, none of which is worth
        re-implementing here.
      */}
      <Dialog open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetContent side="right" className="w-[min(320px,88vw)] p-5 pt-14">
          <DialogTitle className="sr-only">Menu</DialogTitle>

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

          <div className="mt-5 flex flex-col gap-2">
            <Button asChild className="w-full" onClick={() => setMenuOpen(false)}>
              <Link href={isSignedIn ? "/dashboard" : "/signup"}>
                {isSignedIn ? "Go to dashboard" : "Create an account"}
              </Link>
            </Button>
            {isSignedIn ? (
              <Button
                asChild
                variant="secondary"
                className="w-full"
                onClick={() => setMenuOpen(false)}
              >
                <Link href="/profile">Your profile</Link>
              </Button>
            ) : (
              <Button
                asChild
                variant="secondary"
                className="w-full"
                onClick={() => setMenuOpen(false)}
              >
                <Link href="/login">Log in</Link>
              </Button>
            )}
            <Button
              asChild
              variant="ghost"
              className="w-full"
              onClick={() => setMenuOpen(false)}
            >
              <Link href="/explore">Browse without an account</Link>
            </Button>
          </div>
        </SheetContent>
      </Dialog>
    </header>
  );
}
