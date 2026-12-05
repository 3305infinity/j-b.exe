"use client";

import { useCallback } from "react";

import { createPersistentStore, useStore } from "@/hooks/create-store";
import type { NotificationSettings, Profile } from "@/lib/types";

/** A blank profile. No sample identity — the user fills this in themselves. */
export const EMPTY_PROFILE: Profile = {
  name: "",
  headline: "",
  email: "",
  location: "",
  gradYear: null,
  degree: "",
  branch: "",
  college: "",
  skills: [],
  bio: "",
  links: [],
  preferredTypes: [],
  preferredModes: [],
  minStipend: 0,
};

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  deadlineReminders: true,
  weeklyWrapped: true,
  newMatches: true,
  applicationUpdates: true,
  productNews: false,
};

const profileStore = createPersistentStore<Profile>(
  "noddy-profile",
  EMPTY_PROFILE,
  (v) => typeof v === "object" && v !== null,
);

const settingsStore = createPersistentStore<NotificationSettings>(
  "noddy-notification-settings",
  DEFAULT_NOTIFICATION_SETTINGS,
  (v) => typeof v === "object" && v !== null,
);

export function useProfile() {
  const profile = useStore(profileStore);

  const updateProfile = useCallback((patch: Partial<Profile>) => {
    profileStore.set((prev) => ({ ...prev, ...patch }));
  }, []);

  const clearProfile = useCallback(() => profileStore.reset(), []);

  /** Enough filled in to personalise the UI. */
  const hasProfile = profile.name.trim().length > 0;

  return { profile, updateProfile, clearProfile, hasProfile };
}

export function useNotificationSettings() {
  const settings = useStore(settingsStore);

  const toggle = useCallback((key: keyof NotificationSettings) => {
    settingsStore.set((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const resetSettings = useCallback(() => settingsStore.reset(), []);

  return { settings, toggle, resetSettings };
}
