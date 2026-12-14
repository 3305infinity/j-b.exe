"use client";

import * as React from "react";
import Link from "next/link";
import {
  Bell,
  Flame,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Search,
  Settings,
  Sparkles,
  Sun,
  TrendingUp,
  User,
} from "lucide-react";

import { GlobalSearch, useGlobalSearch } from "@/components/app/global-search";
import { SidebarNav } from "@/components/app/sidebar-nav";
import { Dialog, DialogTitle, SheetContent } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar } from "@/components/ui/surface";
import {
  useNotifications,
  type NotificationKind,
} from "@/hooks/use-notifications";
import { useProfile } from "@/hooks/use-profile";
import { useMounted } from "@/hooks/use-mounted";
import { useAuth, useSignOut } from "@/hooks/use-auth";
import { useTheme } from "@/hooks/use-theme";
import { cn, formatRelativeFromIso } from "@/lib/utils";

/** Keyed on the NotificationKind enum the server actually sends. */
const NOTIFICATION_ICON: Record<NotificationKind, typeof Flame> = {
  DEADLINE: Flame,
  NEW_MATCH: Sparkles,
  SAVED_SEARCH: Sparkles,
  DIGEST: TrendingUp,
  APPLICATION_FOLLOWUP: TrendingUp,
};

function NotificationsMenu() {
  const { notifications, unreadCount, markRead, markAllRead } =
    useNotifications();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread` : ""}`}
          className="relative grid size-9 place-items-center rounded-lg border border-line text-muted transition-colors hover:border-line-strong hover:text-foreground"
        >
          <Bell className="size-[17px]" />
          {unreadCount > 0 && (
            <span className="absolute -right-1.5 -top-1.5 grid min-w-[18px] animate-pop place-items-center rounded-full bg-brand px-1 text-[10px] font-bold text-white">
              {unreadCount}
            </span>
          )}
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-[340px] p-0">
        <div className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-3">
          <p className="text-[13.5px] font-semibold text-foreground">
            Notifications
          </p>
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={markAllRead}
              className="text-[12px] text-muted transition-colors hover:text-foreground"
            >
              Mark all read
            </button>
          )}
        </div>

        <div className="max-h-[360px] overflow-y-auto p-1.5">
          {notifications.length === 0 && (
            <p className="px-3.5 py-8 text-center text-[13px] text-muted-2">
              Nothing yet. New matches, deadline reminders and saved-search
              results appear here.
            </p>
          )}

          {notifications.map((n) => {
            const Icon = NOTIFICATION_ICON[n.kind];
            const body = (
              <>
                <span
                  className={cn(
                    "mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg",
                    n.read
                      ? "bg-foreground/[0.05] text-muted-2"
                      : "bg-brand/15 text-brand-sky",
                  )}
                >
                  <Icon className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      "block text-[13px] font-medium leading-snug",
                      n.read ? "text-muted" : "text-foreground",
                    )}
                  >
                    {n.title}
                  </span>
                  <span className="mt-0.5 block text-[12px] leading-snug text-muted-2">
                    {n.body}
                  </span>
                  <span className="mt-1 block text-[11px] text-muted-2">
                    {formatRelativeFromIso(n.createdAt)}
                  </span>
                </span>
                {!n.read && (
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-brand" />
                )}
              </>
            );

            return (
              <DropdownMenuItem key={n.id} asChild onSelect={() => markRead(n.id)}>
                {n.href ? (
                  <Link href={n.href} className="flex items-start gap-2.5">
                    {body}
                  </Link>
                ) : (
                  <div className="flex items-start gap-2.5">{body}</div>
                )}
              </DropdownMenuItem>
            );
          })}
        </div>

        <p className="border-t border-line px-3.5 py-2.5 text-[11px] text-muted-2">
          Delivery is not wired up — notifications appear in-app only.
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The account menu.
 *
 * Exported because the landing header needs exactly this. It used to show a
 * generic "Open app" button to a signed-in visitor, which named no
 * destination and said nothing about who was signed in — a person arriving
 * at the marketing page could not tell whose account they were in, or get
 * to their profile without first guessing that "Open app" meant the
 * dashboard. Reusing the real menu keeps the two headers from drifting.
 */
export function UserMenu() {
  const { profile, hasProfile } = useProfile();
  const { user } = useAuth();
  const signOut = useSignOut();
  const { theme, toggleTheme } = useTheme();

  // Falls back through profile name, then account name, then the email —
  // never a placeholder that looks like a real identity.
  const displayName =
    (hasProfile && profile.name) || user?.name || user?.email || "Account";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Account menu"
          className="rounded-full outline-none ring-offset-2 ring-offset-background focus-visible:ring-2 focus-visible:ring-brand"
        >
          <Avatar name={displayName} className="size-9" />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-[240px]">
        <div className="flex items-center gap-2.5 px-2.5 py-2">
          <Avatar name={displayName} className="size-9" />
          <div className="min-w-0">
            <p className="truncate text-[13.5px] font-semibold text-foreground">
              {displayName}
            </p>
            <p className="truncate text-[11.5px] text-muted">
              {user?.email ?? "Not signed in"}
            </p>
            {user && !user.emailVerified && (
              <p className="mt-0.5 text-[10.5px] text-amber-300">
                Email not confirmed
              </p>
            )}
          </div>
        </div>

        <DropdownMenuSeparator />

        <DropdownMenuItem asChild>
          <Link href="/dashboard">
            <LayoutDashboard />
            Dashboard
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/profile">
            <User />
            Profile
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/settings">
            <Settings />
            Settings
          </Link>
        </DropdownMenuItem>

        <DropdownMenuItem onSelect={(e) => { e.preventDefault(); toggleTheme(); }}>
          {theme === "dark" ? <Sun /> : <Moon />}
          {theme === "dark" ? "Light theme" : "Dark theme"}
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem onSelect={() => void signOut()}>
          <LogOut />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Topbar() {
  const { open, setOpen } = useGlobalSearch();
  const [menuOpen, setMenuOpen] = React.useState(false);
  // Read navigator only once mounted — it is not a prerenderable value.
  const mounted = useMounted();
  const isMac = mounted && /Mac|iPhone|iPad/.test(navigator.platform);

  return (
    <>
      <header className="sticky top-0 z-40 border-b border-line bg-background/85 backdrop-blur-xl">
        <div className="flex h-16 items-center gap-3 px-4 sm:px-6">
          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            aria-label="Open navigation"
            className="grid size-9 shrink-0 place-items-center rounded-lg border border-line text-muted transition-colors hover:text-foreground lg:hidden"
          >
            <Menu className="size-[18px]" />
          </button>

          {/* Search trigger */}
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-xl border border-line bg-surface px-3 text-left text-muted-2 transition-colors hover:border-line-strong sm:max-w-[420px]"
          >
            <Search className="size-4 shrink-0" />
            <span className="truncate text-[13.5px]">
              Search opportunities…
            </span>
            <kbd className="ml-auto hidden shrink-0 rounded border border-line px-1.5 py-0.5 font-sans text-[10.5px] sm:block">
              {isMac ? "⌘" : "Ctrl"} K
            </kbd>
          </button>

          <div className="ml-auto flex shrink-0 items-center gap-2">
            <NotificationsMenu />
            <UserMenu />
          </div>
        </div>
      </header>

      <GlobalSearch open={open} onOpenChange={setOpen} />

      {/* Mobile navigation sheet */}
      <Dialog open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetContent side="left" className="p-2">
          <DialogTitle className="sr-only">Navigation</DialogTitle>
          <SidebarNav onNavigate={() => setMenuOpen(false)} />
        </SheetContent>
      </Dialog>
    </>
  );
}

export { NotificationsMenu };
