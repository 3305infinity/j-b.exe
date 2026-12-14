import type { Metadata } from "next";
import { Instrument_Serif, JetBrains_Mono, Manrope } from "next/font/google";

import { AppProviders } from "@/components/providers/app-providers";
import { themeInitScript } from "@/hooks/use-theme";
import { SITE } from "@/lib/site";
import "./globals.css";

/**
 * Three faces, each doing one job.
 *
 * Geist was here before, and Geist is the problem: it is the default on
 * every framework demo and AI-generated landing page, so a product wearing
 * it reads as a template before anyone gets to the words. Nothing was
 * wrong with it technically — it is just invisible in the worst way.
 *
 * Instrument Serif carries the headlines. A real display serif with a
 * proper italic gives a page an opinion, and it is the single change that
 * moves this furthest from the generic. Manrope does the interface work:
 * a grotesque with slightly humanist curves, so dense job cards stay
 * readable without feeling like a dashboard. JetBrains Mono is for the
 * things that are literally data — counts, timestamps, source ids.
 */
const display = Instrument_Serif({
  variable: "--font-display-face",
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  display: "swap",
});

const sans = Manrope({
  variable: "--font-sans-face",
  subsets: ["latin"],
  display: "swap",
});

const mono = JetBrains_Mono({
  variable: "--font-mono-face",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: `${SITE.name} — ${SITE.tagline}`,
  description: SITE.description,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      /*
        No `dark` class: light is what a first visit gets, and what the
        server renders. The init script below adds `dark` before paint
        for anyone who has chosen it, so there is still no flash.

        This must agree with `getServerSnapshot` in use-theme and with
        the fallback in `themeInitScript`. All three say light.
      */
      className={`${sans.variable} ${display.variable} ${mono.variable} h-full`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="flex min-h-full flex-col bg-background text-foreground antialiased">
        <AppProviders>{children}</AppProviders>
      </body>
    </html>
  );
}
