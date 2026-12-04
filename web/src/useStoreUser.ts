import { useConvexAuth, useMutation } from "convex/react";
import { useEffect, useState } from "react";
import { api } from "@starter/backend/api";

/**
 * After Convex accepts the Clerk token, make sure the caller has a user row.
 * Returns true once user-scoped queries are safe to run.
 */
export function useStoreUser(): boolean {
  const { isAuthenticated } = useConvexAuth();
  const store = useMutation(api.users.store);
  const [stored, setStored] = useState<{ ok: boolean }>({ ok: false });

  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    void store({}).then(() => {
      if (!cancelled) setStored({ ok: true });
    });
    return () => {
      cancelled = true;
      setStored({ ok: false });
    };
  }, [isAuthenticated, store]);

  return isAuthenticated && stored.ok;
}
