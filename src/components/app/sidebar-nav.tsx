"use client";

import { Suspense } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion } from "framer-motion";
import { Info, LogOut } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useApplications } from "@/hooks/use-applications";
import { useAuth, useSignOut } from "@/hooks/use-auth";
import { useSaved } from "@/hooks/use-saved";
import { NAV_ITEMS, SECONDARY_NAV, SITE, type NavItem } from "@/lib/site";
import { cn } from "@/lib/utils";

/** True for the item's own route and anything nested under it. */
export function isActivePath(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function NavLink({
  item,
  badge,
  pathname,
  onNavigate,
}: {
  item: NavItem;
  badge?: number;
  /** Empty string renders the link with no active state. */
  pathname: string;
  onNavigate?: () => void;
}) {
  const active = pathname !== "" && isActivePath(pathname, item.href);
  const Icon = item.icon;

  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-[14px] font-medium transition-colors",
        active ? "text-foreground" : "text-muted hover:text-foreground",
      )}
    >
      {active && (
        <motion.span
          layoutId="sidebar-active"
          transition={{ type: "spring", stiffness: 420, damping: 34 }}
          className="absolute inset-0 -z-10 rounded-xl border border-brand/40 bg-brand/[0.14]"
        />
      )}

      <Icon
        className={cn(
          "size-[18px] shrink-0 transition-colors",
          active ? "text-brand-sky" : "text-muted-2 group-hover:text-foreground",
        )}
      />

      <span className="flex-1 truncate">{item.label}</span>

      {badge !== undefined && badge > 0 && (
        <span className="shrink-0 rounded-md bg-foreground/[0.08] px-1.5 py-0.5 text-[11px] font-semibold text-muted">
          {badge}
        </span>
      )}
    </Link>
  );
}

/**
 * The nav itself, with the current path passed in rather than read.
 *
 * Keeping `usePathname` out of here is what lets the sidebar prerender on
 * dynamic routes: the fallback renders this same markup with no active item,
 * so the navigation is present on first paint instead of popping in.
 */
function SidebarNavMarkup({
  pathname,
  onNavigate,
}: {
  pathname: string;
  onNavigate?: () => void;
}) {
  const { count: savedCount } = useSaved();
  const { applications } = useApplications();
  const { isSignedIn, isLoading } = useAuth();
  const signOut = useSignOut();

  const badges: Record<string, number> = {
    "/saved": savedCount,
    "/applications": applications.length,
  };

  // Signed out, the rail offers the two things that actually work without
  // an account — browsing and signing in — rather than six links that all
  // bounce to a login page.
  if (!isLoading && !isSignedIn) {
    return (
      <div className="flex h-full flex-col">
        <Link
          href="/"
          onClick={onNavigate}
          className="flex items-center gap-2.5 px-3 py-5 font-semibold tracking-tight text-foreground"
        >
          <span className="grid size-8 place-items-center rounded-lg bg-gradient-to-br from-brand-sky to-brand-violet shadow-[0_8px_20px_-8px_var(--brand)]">
            <span className="text-[14px] font-bold text-white">J</span>
          </span>
          <span className="text-[17px]">{SITE.name}</span>
        </Link>

        <nav className="flex flex-1 flex-col gap-1 overflow-y-auto px-1">
          {NAV_ITEMS.filter((i) => i.href === "/explore").map((item) => (
            <NavLink
              key={item.href}
              item={item}
              pathname={pathname}
              onNavigate={onNavigate}
            />
          ))}
          <NavLink
            item={{
              href: "/#how-it-works",
              label: "About",
              icon: Info,
              hint: "What this is and how it works",
            }}
            pathname={pathname}
            onNavigate={onNavigate}
          />
        </nav>

        <div className="space-y-2 px-3 pb-4">
          <p className="text-[11.5px] leading-relaxed text-muted-2">
            Browsing works without an account. Saving jobs and tracking
            applications need one.
          </p>
          <Button asChild className="w-full" onClick={onNavigate}>
            <Link href="/signup">Sign up</Link>
          </Button>
          <Button
            asChild
            variant="secondary"
            className="w-full"
            onClick={onNavigate}
          >
            <Link href="/login">Log in</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <Link
        href="/"
        onClick={onNavigate}
        className="flex items-center gap-2.5 px-3 py-5 font-semibold tracking-tight text-foreground"
      >
        <span className="grid size-8 place-items-center rounded-lg bg-gradient-to-br from-brand-sky to-brand-violet shadow-[0_8px_20px_-8px_var(--brand)]">
          <span className="text-[14px] font-bold text-white">J</span>
        </span>
        <span className="text-[17px]">{SITE.name}</span>
      </Link>

      <nav className="flex flex-1 flex-col gap-1 overflow-y-auto px-1">
        {NAV_ITEMS.map((item) => (
          <NavLink
            key={item.href}
            item={item}
            badge={badges[item.href]}
            pathname={pathname}
            onNavigate={onNavigate}
          />
        ))}

        <div className="my-3 h-px bg-line" />

        {SECONDARY_NAV.map((item) => (
          <NavLink
            key={item.href}
            item={item}
            pathname={pathname}
            onNavigate={onNavigate}
          />
        ))}
      </nav>

      <button
        type="button"
        onClick={() => void signOut()}
        className="mx-1 mb-3 mt-1 flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13.5px] text-muted transition-colors hover:bg-foreground/[0.04] hover:text-foreground"
      >
        <LogOut className="size-[18px]" />
        Log out
      </button>
    </div>
  );
}

function SidebarNavActive({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return <SidebarNavMarkup pathname={pathname} onNavigate={onNavigate} />;
}

/** Shared by the desktop sidebar and the mobile sheet. */
export function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <Suspense fallback={<SidebarNavMarkup pathname="" onNavigate={onNavigate} />}>
      <SidebarNavActive onNavigate={onNavigate} />
    </Suspense>
  );
}
