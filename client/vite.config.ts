import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

// Node's process, without adding Node's types to the web app.
declare const process: { env: Record<string, string | undefined>; cwd(): string };

/**
 * Fills in %SITE_URL% in index.html with VITE_SITE_URL, the web app's public
 * address, for the link-preview tags: previews need the image's full address.
 * Without it, the addresses stay relative, which some previews still accept.
 */
const siteUrl = (url: string): Plugin => ({
  name: "site-url",
  transformIndexHtml: (html) =>
    (url ? html : html.replace(/\s*<meta property="og:url"[^>]*>/, "")).replaceAll(
      "%SITE_URL%",
      url.replace(/\/$/, ""),
    ),
});

// In development, the app calls /api on its own address and Vite passes those
// requests on to the API, so the browser never makes a cross-origin request.
// To call an API somewhere else instead, set VITE_API_URL (see .env.example).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd());
  return {
    plugins: [react(), siteUrl(process.env.VITE_SITE_URL ?? env.VITE_SITE_URL ?? "")],
    server: {
      port: 5175,
      proxy: { "/api": process.env.API_PROXY_TARGET || "http://localhost:4100" },
    },
  };
});
