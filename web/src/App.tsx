import { SignInButton, UserButton } from "@clerk/react";
import { Authenticated, AuthLoading, Unauthenticated } from "convex/react";
import { Notes } from "./Notes";
import { useStoreUser } from "./useStoreUser";

export function App() {
  return (
    <div className="mx-auto flex min-h-dvh max-w-xl flex-col gap-8 px-4 py-10">
      <header className="flex items-center justify-between">
        <h1 className="text-lg font-semibold tracking-tight">Starter</h1>
        <Authenticated>
          <UserButton />
        </Authenticated>
      </header>

      {/* These gates reflect CONVEX's view of auth (token verified by the
          backend), not just Clerk's client state. */}
      <AuthLoading>
        <p className="text-sm text-neutral-500">Loading…</p>
      </AuthLoading>
      <Unauthenticated>
        <div className="flex flex-col items-start gap-3">
          <p className="text-neutral-600 dark:text-neutral-400">Sign in to see your notes.</p>
          <SignInButton mode="modal">
            <button className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white dark:bg-white dark:text-neutral-900">
              Sign in
            </button>
          </SignInButton>
        </div>
      </Unauthenticated>
      <Authenticated>
        <SignedInContent />
      </Authenticated>
    </div>
  );
}

function SignedInContent() {
  const ready = useStoreUser();
  if (!ready) return <p className="text-sm text-neutral-500">Setting up your account…</p>;
  return <Notes />;
}
