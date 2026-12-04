# Built by Railway from the REPO ROOT (see railway.json), because web imports
# the generated API types from backend/.
FROM node:24-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json backend/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile --filter "@starter/web..."
COPY backend/convex backend/convex
COPY web web

# PUBLIC values only. Railway passes service variables with these names as
# build args. They end up in the JS bundle, like any VITE_ variable.
ARG VITE_CONVEX_URL
ARG VITE_CLERK_PUBLISHABLE_KEY
ARG VITE_POSTHOG_PROJECT_TOKEN=""
ARG VITE_POSTHOG_HOST=""
ARG VITE_APP_SLUG=""
RUN test -n "$VITE_CONVEX_URL" && test -n "$VITE_CLERK_PUBLISHABLE_KEY" \
  && pnpm --filter @starter/web build \
  && node web/scripts/check-bundle.mjs

FROM caddy:2-alpine
COPY web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/web/dist /srv
# Runs as a non-root user; Caddy only needs to read /srv and bind $PORT (>1024).
USER 1000:1000
