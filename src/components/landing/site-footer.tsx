"use client";

import * as React from "react";

// Lucide no longer ships brand marks, so these use neutral equivalents.
import { Compass, GitBranch, Globe, Mail } from "lucide-react";

import { useToast } from "@/components/providers/toast-provider";
import { useMounted } from "@/hooks/use-mounted";
import { SITE } from "@/lib/site";

const FOOTER_NAV: { heading: string; links: { label: string; href: string }[] }[] =
  [
    {
      heading: "Product",
      links: [
        { label: "How it works", href: "#how-it-works" },
        { label: "Categories", href: "#categories" },
        { label: "Saved", href: "/saved" },
        { label: "Profile", href: "/profile" },
      ],
    },
    {
      heading: "The app",
      links: [
        { label: "Discover", href: "/explore" },
        { label: "Applications", href: "/applications" },
        { label: "Dashboard", href: "/dashboard" },
        { label: "Insights", href: "/insights" },
      ],
    },
    {
      heading: "Resources",
      links: [
        { label: "Résumé guide", href: "#" },
        { label: "Interview prep", href: "#" },
        { label: "Hackathon playbook", href: "#" },
        { label: "Changelog", href: "#" },
      ],
    },
    {
      heading: "Company",
      links: [
        { label: "About", href: "#" },
        { label: "Privacy", href: "#" },
        { label: "Terms", href: "#" },
        { label: "Contact", href: "#" },
      ],
    },
  ];

const SOCIALS = [
  { label: "Source", icon: GitBranch },
  { label: "Website", icon: Globe },
  { label: "Email", icon: Mail },
];

export function SiteFooter() {
  const { toast } = useToast();

  // The current year is not a prerenderable value, so it is only read once
  // the component is running on the client.
  const mounted = useMounted();
  const year = mounted ? new Date().getFullYear() : null;

  const notYet = (label: string) =>
    toast(`${label} isn't wired up yet`, "This is a frontend preview — that page hasn't been built.");

  return (
    <footer className="relative border-t border-line bg-surface/30">
      <div className="mx-auto max-w-[1180px] px-5 py-16">
        <div className="grid gap-10 lg:grid-cols-[1.4fr_2.6fr]">
          <div>
            <a
              href="#top"
              className="flex w-fit items-center gap-2.5 font-semibold tracking-tight text-foreground"
            >
              <span className="grid size-8 place-items-center rounded-lg bg-gradient-to-br from-brand-sky to-brand-violet">
                <Compass className="size-[18px] text-white" />
              </span>
              <span className="text-[17px]">{SITE.name}</span>
            </a>

            <p className="mt-4 max-w-[320px] text-[13.5px] leading-relaxed text-muted">
              One feed for jobs, internships, hackathons, competitions,
              scholarships and research — plus the tools to actually keep track
              of them.
            </p>

            <div className="mt-6 flex items-center gap-2">
              {SOCIALS.map((s) => {
                const Icon = s.icon;
                return (
                  <button
                    key={s.label}
                    type="button"
                    onClick={() => notYet(s.label)}
                    aria-label={s.label}
                    className="grid size-9 place-items-center rounded-lg border border-line text-muted transition-colors hover:border-line-strong hover:text-foreground"
                  >
                    <Icon className="size-4" />
                  </button>
                );
              })}
            </div>
          </div>

          <nav className="grid grid-cols-2 gap-8 sm:grid-cols-4">
            {FOOTER_NAV.map((group) => (
              <div key={group.heading}>
                <h3 className="text-[12px] font-semibold uppercase tracking-[0.14em] text-muted-2">
                  {group.heading}
                </h3>
                <ul className="mt-4 flex flex-col gap-2.5">
                  {group.links.map((link) =>
                    link.href === "#" ? (
                      <li key={link.label}>
                        <button
                          type="button"
                          onClick={() => notYet(link.label)}
                          className="text-left text-[13.5px] text-muted transition-colors hover:text-foreground"
                        >
                          {link.label}
                        </button>
                      </li>
                    ) : (
                      <li key={link.label}>
                        <a
                          href={link.href}
                          className="text-[13.5px] text-muted transition-colors hover:text-foreground"
                        >
                          {link.label}
                        </a>
                      </li>
                    ),
                  )}
                </ul>
              </div>
            ))}
          </nav>
        </div>

        <div className="mt-14 flex flex-col gap-4 border-t border-line pt-7 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[12.5px] text-muted-2">
            © {year ?? ""} {SITE.name}. Listings are collected from public
            job boards and link back to the original postings.
          </p>
          <p className="text-[12.5px] text-muted-2">
            Built with Next.js, Tailwind CSS and Lucide.
          </p>
        </div>
      </div>
    </footer>
  );
}
