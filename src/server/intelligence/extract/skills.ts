import {
  ALIAS_INDEX,
  aliasPattern,
  type SkillDefinition,
} from "@/server/intelligence/taxonomy/skills";
import {
  sectionText,
  snippetAround,
  type Section,
} from "@/server/intelligence/extract/support";
import type { ExtractedSkill } from "@/server/intelligence/types";

/**
 * Skill extraction.
 *
 * The hard part is not finding skill names — it is deciding what finding one
 * *means*. Three separate outputs:
 *
 *   REQUIRED  — named in a requirements section, or in a "must have" sentence.
 *   PREFERRED — named in a preferred/nice-to-have section.
 *   INFERRED  — commonly associated with the role, but never stated.
 *
 * Inferred skills are advisory. They are returned in their own bucket, never
 * merged into requirements, and the eligibility engine ignores them entirely.
 */

/** Phrases that negate a skill mention: "no prior React experience needed". */
const NEGATION_PATTERNS = [
  /\bno\s+(?:prior\s+|previous\s+)?(?:experience|knowledge|background)\b/i,
  /\bnot\s+required\b/i,
  /\bdon'?t\s+(?:need|require)\b/i,
  /\bwithout\s+(?:any\s+)?(?:prior\s+)?experience\b/i,
  /\bwe'?ll\s+teach\s+you\b/i,
  /\bwilling\s+to\s+learn\b/i,
];

/** Sentences that mark a skill as a hard requirement wherever they appear. */
const MUST_HAVE_PATTERN =
  /\b(must have|required|requirement|essential|mandatory|you have|proficien|strong (?:knowledge|experience|command)|solid (?:understanding|grasp)|hands[\s-]?on experience)\b/i;

/** Sentences that mark a skill as optional wherever they appear. */
const PREFERRED_PATTERN =
  /\b(preferred|nice to have|bonus|a plus|advantage|desirable|good to have|familiarity|exposure|ideally|would be great)\b/i;

interface Mention {
  skill: SkillDefinition;
  matchedTerm: string;
  index: number;
  length: number;
}

/**
 * Finds every taxonomy term in the text.
 *
 * Overlapping matches are resolved longest-first, so "React Native" claims
 * its span and "React" does not also fire inside it.
 */
export function findSkillMentions(text: string): Mention[] {
  if (!text) return [];

  const claimed: [number, number][] = [];
  const mentions: Mention[] = [];

  const overlaps = (start: number, end: number) =>
    claimed.some(([s, e]) => start < e && end > s);

  // ALIAS_INDEX is pre-sorted longest term first.
  for (const entry of ALIAS_INDEX) {
    const pattern = aliasPattern(entry.term, entry.strict);
    let match: RegExpExecArray | null;

    while ((match = pattern.exec(text)) !== null) {
      const start = match.index;
      const end = start + match[0].length;

      if (overlaps(start, end)) continue;

      // A strict alias must match the taxonomy's own casing. This is what
      // stops "Go to our careers page" and a stray "C" becoming skills.
      if (entry.strict) {
        const canonical =
          entry.term === entry.skill.name.toLowerCase()
            ? entry.skill.name
            : entry.term;
        if (match[0] !== canonical && match[0] !== canonical.toUpperCase()) {
          continue;
        }
      }

      claimed.push([start, end]);
      mentions.push({
        skill: entry.skill,
        matchedTerm: match[0],
        index: start,
        length: match[0].length,
      });
    }
  }

  return mentions.sort((a, b) => a.index - b.index);
}

/** True when the sentence containing `index` negates the requirement. */
function isNegated(text: string, index: number, length: number): boolean {
  const context = snippetAround(text, index, length);
  return NEGATION_PATTERNS.some((p) => p.test(context));
}

/** Which section a character offset falls inside. */
function sectionAt(sections: Section[], index: number): Section | null {
  let found: Section | null = null;
  for (const section of sections) {
    if (section.offset <= index) found = section;
    else break;
  }
  return found;
}

export interface SkillExtractionResult {
  required: ExtractedSkill[];
  preferred: ExtractedSkill[];
  inferred: ExtractedSkill[];
  warnings: string[];
}

/**
 * Role-associated skills, used only to populate the INFERRED bucket.
 *
 * These are a guess about the shape of the work, never a claim about the
 * employer's requirements.
 */
const ROLE_ASSOCIATIONS: { pattern: RegExp; skillIds: string[] }[] = [
  { pattern: /\b(frontend|front[\s-]end|ui engineer)\b/i, skillIds: ["javascript", "html", "css"] },
  { pattern: /\b(backend|back[\s-]end|server[\s-]side)\b/i, skillIds: ["rest-api", "sql"] },
  { pattern: /\b(full[\s-]?stack)\b/i, skillIds: ["javascript", "rest-api", "sql"] },
  { pattern: /\b(data (analyst|analytics))\b/i, skillIds: ["sql", "excel", "data-analysis"] },
  { pattern: /\b(data scientist|machine learning|ml engineer)\b/i, skillIds: ["python", "statistics", "machine-learning"] },
  { pattern: /\b(devops|sre|site reliability|platform engineer)\b/i, skillIds: ["linux", "docker", "cicd"] },
  { pattern: /\b(mobile|android|ios) (developer|engineer)\b/i, skillIds: ["git"] },
  { pattern: /\b(software (engineer|developer)|sde|swe)\b/i, skillIds: ["dsa", "oop", "git"] },
  { pattern: /\b(security engineer|appsec|infosec)\b/i, skillIds: ["security", "linux"] },
  { pattern: /\b(product (manager|owner))\b/i, skillIds: ["product-management", "agile"] },
];

export function extractSkills(options: {
  description: string;
  sections: Section[];
  title: string;
  /** Skills the source API supplied as structured data. */
  sourceSkills?: string[];
}): SkillExtractionResult {
  const { description, sections, title, sourceSkills = [] } = options;
  const warnings: string[] = [];

  const required = new Map<string, ExtractedSkill>();
  const preferred = new Map<string, ExtractedSkill>();
  const inferred = new Map<string, ExtractedSkill>();

  /* --- 1. Skills the source stated as structured data are required. ----- */
  for (const raw of sourceSkills) {
    const resolved = ALIAS_INDEX.find(
      (entry) => entry.term === raw.trim().toLowerCase(),
    )?.skill;

    if (!resolved) {
      // An unrecognised tag is still the employer's own word — keep it,
      // flagged, rather than discarding information.
      warnings.push(`Source skill tag not in taxonomy: "${raw}"`);
      continue;
    }

    required.set(resolved.id, {
      skillId: resolved.id,
      name: resolved.name,
      category: resolved.category,
      requirement: "REQUIRED",
      matchedTerm: raw,
      snippet: null,
      confidence: 0.9,
      method: "source-field",
    });
  }

  /* --- 2. Mentions in the description. ---------------------------------- */
  const hasSections = sections.length > 0;

  for (const mention of findSkillMentions(description)) {
    if (isNegated(description, mention.index, mention.length)) {
      warnings.push(
        `Ignored "${mention.matchedTerm}" — the surrounding sentence negates it`,
      );
      continue;
    }

    const snippet = snippetAround(description, mention.index, mention.length);
    const section = hasSections ? sectionAt(sections, mention.index) : null;

    // Sentence-level wording overrides the section it sits in: a "nice to
    // have" line inside a Requirements block is still a nice-to-have.
    let bucket: "required" | "preferred";

    if (PREFERRED_PATTERN.test(snippet)) {
      bucket = "preferred";
    } else if (MUST_HAVE_PATTERN.test(snippet)) {
      bucket = "required";
    } else if (section?.kind === "preferred") {
      bucket = "preferred";
    } else if (
      section?.kind === "requirements" ||
      section?.kind === "qualifications"
    ) {
      bucket = "required";
    } else {
      // Mentioned somewhere unclassified — responsibilities, or free prose.
      // Not stated as a requirement, so it is preferred at best.
      bucket = "preferred";
    }

    const target = bucket === "required" ? required : preferred;
    const other = bucket === "required" ? preferred : required;

    // A skill named as required anywhere wins over a softer mention.
    if (bucket === "required") other.delete(mention.skill.id);
    else if (required.has(mention.skill.id)) continue;

    if (!target.has(mention.skill.id)) {
      target.set(mention.skill.id, {
        skillId: mention.skill.id,
        name: mention.skill.name,
        category: mention.skill.category,
        requirement: bucket === "required" ? "REQUIRED" : "PREFERRED",
        matchedTerm: mention.matchedTerm,
        snippet,
        confidence: section ? 0.85 : 0.65,
        method: "taxonomy",
      });
    }
  }

  /* --- 3. Role associations, strictly advisory. ------------------------- */
  const roleText = `${title} ${description.slice(0, 400)}`;

  for (const association of ROLE_ASSOCIATIONS) {
    if (!association.pattern.test(roleText)) continue;

    for (const skillId of association.skillIds) {
      if (required.has(skillId) || preferred.has(skillId)) continue;

      const skill = ALIAS_INDEX.find((e) => e.skill.id === skillId)?.skill;
      if (!skill) continue;

      inferred.set(skillId, {
        skillId: skill.id,
        name: skill.name,
        category: skill.category,
        requirement: "INFERRED",
        matchedTerm: null,
        // No snippet: nothing in the description says this. That absence is
        // the point, and is why it cannot be shown as a requirement.
        snippet: null,
        confidence: 0.4,
        method: "inference",
      });
    }
  }

  return {
    required: [...required.values()],
    preferred: [...preferred.values()],
    inferred: [...inferred.values()],
    warnings,
  };
}

/** Convenience for the requirements-only view. */
export function requiredSkillIds(result: SkillExtractionResult): string[] {
  return result.required.map((s) => s.skillId);
}

export { sectionText };
