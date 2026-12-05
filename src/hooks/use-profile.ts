"use client";

import { useCallback } from "react";
import useSWR from "swr";

import {
  fetcher,
  isUnauthenticated,
  mutateJson,
  type ProfileResponse,
  type UserProfile,
} from "@/lib/api";
import { createPersistentStore, useStore } from "@/hooks/create-store";
import { useAuth } from "@/hooks/use-auth";
import type { NotificationSettings } from "@/lib/types";

/**
 * The signed-in user's profile, stored in Postgres.
 *
 * Optional fields stay null until the user fills them in. That matters most
 * for `gradYear`, `cgpa` and `backlogs`: the eligibility engine treats a
 * missing value as INSUFFICIENT_INFO, not a pass, so defaulting any of them
 * to a number here would quietly tell people they qualify for things they
 * do not.
 */
const KEY = "/api/me";

export const EMPTY_PROFILE: UserProfile = {
  id: "",
  name: "",
  email: "",
  emailVerified: false,
  headline: null,
  bio: null,
  location: null,
  college: null,
  gradYear: null,
  degree: null,
  branch: null,
  cgpa: null,
  backlogs: null,
  skills: [],
  preferredTypes: [],
  preferredModes: [],
  preferredRoles: [],
  preferredLocations: [],
  minStipend: 0,
  expectedStipend: null,
  onboardedAt: null,
  links: [],
};

export function useProfile() {
  const { isSignedIn } = useAuth();

  // Not even requested while signed out, so a logged-out visitor never sees
  // a spurious error on a page that simply needs an account.
  const { data, error, isLoading, mutate } = useSWR<ProfileResponse>(
    isSignedIn ? KEY : null,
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
            needsOnboarding: data?.needsOnboarding ?? false,
          },
          rollbackOnError: true,
          revalidate: false,
        },
      );
    },
    [profile, data, mutate],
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
    needsOnboarding: data?.needsOnboarding ?? false,
    updateProfile,
    clearProfile,
    isLoading: isSignedIn && isLoading,
    // A 401 means "signed out", which is a state, not a failure.
    error: isUnauthenticated(error) ? undefined : (error as Error | undefined),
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
  "jbfinder-notification-settings",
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
