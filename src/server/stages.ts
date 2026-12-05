import type { ApplicationStage } from "@/lib/types";

/**
 * Translation between the UI's lowercase stage ids and the database enum.
 *
 * Kept in one place so a route handler cannot invent a third spelling.
 */
export const DB_STAGE: Record<ApplicationStage, string> = {
  interested: "INTERESTED",
  applied: "APPLIED",
  assessment: "ASSESSMENT",
  interview: "INTERVIEW",
  offer: "OFFER",
  rejected: "REJECTED",
};

export const UI_STAGE: Record<string, ApplicationStage> = Object.fromEntries(
  Object.entries(DB_STAGE).map(([ui, db]) => [db, ui as ApplicationStage]),
) as Record<string, ApplicationStage>;

export function toDbStage(stage: string): string | null {
  return DB_STAGE[stage as ApplicationStage] ?? null;
}

export function toUiStage(stage: string): ApplicationStage {
  return UI_STAGE[stage] ?? "interested";
}
