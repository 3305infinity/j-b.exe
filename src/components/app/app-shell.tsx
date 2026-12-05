"use client";

import { Suspense } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { Compass, Info, LogIn } from "lucide-react";

import { SidebarNav, isActivePath } from "@/components/app/sidebar-nav";
import { Topbar } from "@/components/app/topbar";
import { useAuth } from "@/hooks/use-auth";
import { NAV_ITEMS, type NavItem } from "@/lib/site";
import { cn } from "@/lib/utils";

/**
 * What the bottom bar offers a signed-out visitor.
 *
 * Browsing is public, so they land here legitimately — and showing them five
 * tabs that all bounce to a login page would be a worse experience than
 * showing the two that work.
 */
const SIGNED_OUT_TABS: NavItem[] = [
  { href: "/explore", label: "Explore", icon: Compass, hint: "Browse jobs" },
  { href: "/#how-it-works", label: "About", icon: Info, hint: "What this is" },
  { href: "/login", label: "Log in", icon: LogIn, hint: "Access your account" },
];

/**
 * Bottom tab bar, phones only. Settings stays in the sheet.
 *
 * The current path is a prop rather than a hook read, so the bar can render
 * inside a Suspense fallback on dynamic routes instead of blocking prerender.
 */
function TabBarMarkup({
  pathname,
  items,
}: {
  pathname: string;
  items: NavItem[];
}) {
  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-background/90 backdrop-blur-xl lg:hidden"
    >
      <ul className="flex items-stretch">
        {items.map((item) => {
          const active = pathname !== "" && isActivePath(pathname, item.href);
          const Icon = item.icon;

          return (
            <li key={item.href} className="flex-1">
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex flex-col items-center gap-1 px-1 py-2.5 text-[10.5px] font-medium transition-colors",
                  active ? "text-brand-sky" : "text-muted-2",
                )}
              >
                <Icon className="size-[19px]" />
                <span className="truncate">{item.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function TabBarActive() {
  const pathname = usePathname();
  const { isSignedIn, isLoading } = useAuth();

  // Until the session resolves, show the public set — guessing wrong in that
  // direction offers a working link rather than a redirect.
  const items =
    !isLoading && isSignedIn ? NAV_ITEMS.slice(0, 5) : SIGNED_OUT_TABS;

  return <TabBarMarkup pathname={pathname} items={items} />;
}

function MobileTabBar() {
  return (
    <Suspense fallback={<TabBarMarkup pathname="" items={SIGNED_OUT_TABS} />}>
      <TabBarActive />
    </Suspense>
  );
}

/** Chrome shared by every signed-in-looking route. */
export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen">
      {/*
        Keyboard users land on the sidebar first and would otherwise tab
        through the whole nav on every page. Visible only when focused.
      */}
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-brand focus:px-4 focus:py-2.5 focus:text-[13px] focus:font-medium focus:text-white"
      >
        Skip to content
      </a>

      <aside className="fixed inset-y-0 left-0 hidden w-[248px] shrink-0 border-r border-line bg-surface/30 px-2 lg:block">
        <SidebarNav />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col lg:pl-[248px]">
        <Topbar />

        <main
          id="main"
          tabIndex={-1}
          className="flex-1 px-4 pb-24 pt-6 outline-none sm:px-6 sm:pb-16 lg:pb-12"
        >
          <div className="mx-auto max-w-[1180px]">{children}</div>
        </main>
      </div>

      <MobileTabBar />
    </div>
  );
}
