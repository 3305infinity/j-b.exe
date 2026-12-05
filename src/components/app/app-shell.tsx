"use client";

import { Suspense } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { SidebarNav, isActivePath } from "@/components/app/sidebar-nav";
import { Topbar } from "@/components/app/topbar";
import { NAV_ITEMS } from "@/lib/site";
import { cn } from "@/lib/utils";

/**
 * Bottom tab bar, phones only. Settings stays in the sheet.
 *
 * The current path is a prop rather than a hook read, so the bar can render
 * inside a Suspense fallback on dynamic routes instead of blocking prerender.
 */
function TabBarMarkup({ pathname }: { pathname: string }) {
  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-background/90 backdrop-blur-xl lg:hidden"
    >
      <ul className="flex items-stretch">
        {NAV_ITEMS.slice(0, 5).map((item) => {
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
  return <TabBarMarkup pathname={pathname} />;
}

function MobileTabBar() {
  return (
    <Suspense fallback={<TabBarMarkup pathname="" />}>
      <TabBarActive />
    </Suspense>
  );
}

/** Chrome shared by every signed-in-looking route. */
export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen">
      <aside className="fixed inset-y-0 left-0 hidden w-[248px] shrink-0 border-r border-line bg-surface/30 px-2 lg:block">
        <SidebarNav />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col lg:pl-[248px]">
        <Topbar />

        <main className="flex-1 px-4 pb-24 pt-6 sm:px-6 sm:pb-16 lg:pb-12">
          <div className="mx-auto max-w-[1180px]">{children}</div>
        </main>
      </div>

      <MobileTabBar />
    </div>
  );
}
