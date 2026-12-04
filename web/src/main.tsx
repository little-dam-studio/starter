import { ClerkProvider, useAuth } from "@clerk/react";
import { PostHogProvider } from "@posthog/react";
import { ConvexReactClient } from "convex/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { posthog } from "./analytics";
import { AnalyticsIdentity } from "./AnalyticsIdentity";
import { App } from "./App";
import { env } from "./env";
import "./index.css";

const convex = new ConvexReactClient(env.convexUrl);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PostHogProvider client={posthog}>
      <ClerkProvider publishableKey={env.clerkPublishableKey} afterSignOutUrl="/">
        <AnalyticsIdentity />
        {/* Sends Clerk's short-lived session token to Convex and refreshes it.
            The browser never holds a long-lived credential. */}
        <ConvexProviderWithClerk client={convex} useAuth={useAuth}>
          <App />
        </ConvexProviderWithClerk>
      </ClerkProvider>
    </PostHogProvider>
  </StrictMode>,
);
