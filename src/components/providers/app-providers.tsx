"use client";

import * as React from "react";

import { SearchProvider } from "@/components/providers/search-provider";
import { ToastProvider } from "@/components/providers/toast-provider";

/**
 * Single mounting point for shared client state. Future product sections
 * (Explore, My Applications, Dashboard, Insights, Career Buddy) can consume
 * the same contexts by rendering inside the root layout.
 *
 * Theme and saved-opportunity state deliberately live in external stores
 * (`@/hooks/use-theme`, `@/hooks/use-saved`) rather than context, so they work
 * from anywhere without a provider.
 */
export function AppProviders({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <SearchProvider>{children}</SearchProvider>
    </ToastProvider>
  );
}
