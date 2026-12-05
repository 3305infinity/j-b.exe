import { toNextJsHandler } from "better-auth/next-js";

import { auth } from "@/server/auth";

export const dynamic = "force-dynamic";

/**
 * Every auth endpoint: sign-up, sign-in, sign-out, session, email
 * verification, forgot/reset password.
 *
 * Better Auth handles validation, hashing, token issuing and cookie setting.
 * This file exists only to mount it.
 */
export const { GET, POST } = toNextJsHandler(auth);
