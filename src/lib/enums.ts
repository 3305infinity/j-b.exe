/**
 * Translation between the database enums and the UI's lowercase keys.
 *
 * The API speaks Prisma enums (`FULL_TIME`, `ONSITE`, `NONE`); the design
 * system's taxonomy speaks lowercase kebab keys (`full-time`, `onsite`,
 * `none`). Both already existed, so rather than renaming one of them this
 * file is the single crossing point — a component that converts inline is a
 * bug waiting to happen.
 *
 * `UNKNOWN` and `OTHER` deliberately map to `null`. They mean "the source did
 * not say", and the UI must render that as an absence, never as a value.
 */

import type {
  ExperienceLevel,
  OpportunityType,
  RoleCategory,
  WorkMode,
} from "@/lib/types";

/** `FULL_TIME` → `full-time`. */
export function toUiKey(dbValue: string): string {
  return dbValue.toLowerCase().replace(/_/g, "-");
}

/** `full-time` → `FULL_TIME`. */
export function toDbEnum(uiKey: string): string {
  return uiKey.toUpperCase().replace(/-/g, "_");
}

export function toTypeKey(dbValue: string): OpportunityType {
  return toUiKey(dbValue) as OpportunityType;
}

/** Null for `UNKNOWN` — an unstated work mode is not a mode. */
export function toModeKey(dbValue: string): WorkMode | null {
  const key = toUiKey(dbValue);
  return key === "unknown" ? null : (key as WorkMode);
}

/** Null for `UNKNOWN` — never shown as "no experience required". */
export function toExperienceKey(dbValue: string): ExperienceLevel | null {
  const key = toUiKey(dbValue);
  return key === "unknown" ? null : (key as ExperienceLevel);
}

/** Null for `OTHER`, which carries no meaning worth labelling. */
export function toRoleCategoryKey(dbValue: string): RoleCategory | null {
  const key = toUiKey(dbValue);
  return key === "other" ? null : (key as RoleCategory);
}
