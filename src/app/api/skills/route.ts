import { NextResponse } from "next/server";

import {
  SKILL_CATEGORIES,
  skillCatalog,
} from "@/server/intelligence/taxonomy/skills";

export const dynamic = "force-dynamic";

/**
 * The skill taxonomy.
 *
 * Exposes canonical ids, display names, categories and aliases, so a client
 * can resolve "JS" to "javascript" the same way extraction does.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const category = params.get("category");
  const query = params.get("q")?.toLowerCase();

  let skills = skillCatalog();

  if (category) skills = skills.filter((s) => s.category === category);

  if (query) {
    skills = skills.filter(
      (s) =>
        s.name.toLowerCase().includes(query) ||
        s.id.includes(query) ||
        s.aliases.some((a) => a.includes(query)),
    );
  }

  return NextResponse.json({
    categories: SKILL_CATEGORIES,
    total: skills.length,
    skills,
  });
}
