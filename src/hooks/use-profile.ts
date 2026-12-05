"use client";

import { useCallback } from "react";
import useSWR from "swr";

import {
  fetcher,
  mutateJson,
  type ProfileResponse,
  type UserProfile,
} from "@/lib/api";
import { createPersistentStore, useStore } from "@/hooks/create-store";
import type { NotificationSettings } from "@/lib/types";

/**
 * The visitor's profile, persisted in Postgres against their session.
 *
 * `gradYear` is nullable on purpose and stays null until set. An unknown
 * graduation year must never satisfy a stated batch requirement — the
 * eligibility engine treats it as INSUFFICIENT_INFO, not a pass.
 */
const KEY = "/api/me";

export const EMPTY_PROFILE: UserProfile = {
  id: "",
  name: "",
  email: null,
  headline: null,
  bio: null,
  location: null,
  college: null,
  gradYear: null,
  degree: null,
  branch: null,
  skills: [],
  preferredTypes: [],
  preferredModes: [],
  minStipend: 0,
  links: [],
};

export function useProfile() {
  const { data, error, isLoading, mutate } = useSWR<ProfileResponse>(
    KEY,
    fetcher,
    { revalidateOnFocus: false },
  );

  const profile = data?.profile ?? EMPTY_PROFILE;

  const updateProfile = useCallback(
    async (patch: Partial<UserProfile>) => {
      await mutate(
        async () => mutateJson<ProfileResponse>(KEY, "PATCH", patch),
        {
          optimisticData: {
            profile: { ...profile, ...patch },
            hasProfile: Boolean((patch.name ?? profile.name).trim()),
          },
          rollbackOnError: true,
          revalidate: false,
        },
      );
    },
    [profile, mutate],
  );

  const clearProfile = useCallback(async () => {
    await mutate(async () => {
      await mutateJson(KEY, "DELETE");
      return fetcher<ProfileResponse>(KEY);
    });
  }, [mutate]);

  return {
    profile,
    hasProfile: data?.hasProfile ?? false,
    updateProfile,
    clearProfile,
    isLoading,
    error: error as Error | undefined,
  };
}

/* -------------------------------------------------------------------------- */

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  deadlineReminders: true,
  weeklyWrapped: true,
  newMatches: true,
  applicationUpdates: true,
  productNews: false,
};

/**
 * Notification preferences.
 *
 * Still browser-local: nothing delivers notifications yet, so persisting the
 * toggles server-side would imply a capability that does not exist.
 */
const settingsStore = createPersistentStore<NotificationSettings>(
  "noddy-notification-settings",
  DEFAULT_NOTIFICATION_SETTINGS,
  (v) => typeof v === "object" && v !== null,
);

export function useNotificationSettings() {
  const settings = useStore(settingsStore);

  const toggle = useCallback((key: keyof NotificationSettings) => {
    settingsStore.set((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const resetSettings = useCallback(() => settingsStore.reset(), []);

  return { settings, toggle, resetSettings };
}
