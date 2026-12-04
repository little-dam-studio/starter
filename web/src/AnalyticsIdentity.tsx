import { useAuth } from "@clerk/react";
import { useEffect, useRef } from "react";
import { analyticsEnabled, posthog } from "./analytics";

/**
 * Links analytics to the signed-in user (Clerk user id, the same id the
 * backend's `track()` uses) and resets on sign-out, so the next person on
 * this browser doesn't inherit the identity.
 */
export function AnalyticsIdentity() {
  const { isLoaded, userId } = useAuth();
  const identified = useRef<string | null>(null);

  useEffect(() => {
    if (!analyticsEnabled || !isLoaded) return;
    if (userId && identified.current !== userId) {
      posthog.identify(userId);
      identified.current = userId;
    } else if (!userId && identified.current) {
      posthog.reset();
      identified.current = null;
    }
  }, [isLoaded, userId]);

  return null;
}
