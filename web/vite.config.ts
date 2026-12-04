import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  // PostHog region hosts, e.g. eu.i.posthog.com + eu-assets.i.posthog.com.
  const ingest = (env.VITE_POSTHOG_HOST || "https://eu.i.posthog.com").replace(/\/$/, "");
  const assets = ingest.replace(".i.posthog.com", "-assets.i.posthog.com");
  // Same /ingest proxy as web/Caddyfile in production. Cookies are never forwarded.
  const posthogProxy = (target: string) => ({
    target,
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/ingest/, ""),
    headers: { cookie: "" },
  });

  return {
    plugins: [react(), tailwindcss()],
    // Only VITE_* vars reach the bundle. Don't widen this.
    envPrefix: "VITE_",
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        "/ingest/static": posthogProxy(assets),
        "/ingest/array": posthogProxy(assets),
        "/ingest": posthogProxy(ingest),
      },
    },
    build: { sourcemap: false },
  };
});
