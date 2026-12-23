import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { loadEnv, type Plugin } from "vite";
import { defineConfig } from "vitest/config";

/** Only same-origin files may run or load, and the page may talk to nothing but the API. */
export const contentSecurityPolicy = (apiUrl: string) => [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:", // Profile photos are data: URLs. A picture cannot run anything.
  `connect-src 'self' ${new URL(apiUrl).origin}`,
  "base-uri 'none'",
  "form-action 'none'",
  "require-trusted-types-for 'script'",
].join("; ");

/** Added to builds only, because the dev server needs inline scripts for hot reload. */
const cspTag = (policy: string): Plugin => ({
  name: "csp-tag",
  apply: "build",
  transformIndexHtml: () => [
    { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: policy }, injectTo: "head-prepend" },
  ],
});

export default defineConfig(({ mode }) => {
  const policy = contentSecurityPolicy(loadEnv(mode, import.meta.dirname).VITE_API_URL || "http://localhost:3000");
  // The API accepts requests from its APP_ORIGIN only, so the port must not wander.
  const address = { port: 5173, strictPort: true };
  return {
    plugins: [react(), tailwindcss(), cspTag(policy)],
    server: address,
    preview: {
      ...address,
      headers: {
        "Content-Security-Policy": `${policy}; frame-ancestors 'none'`,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    },
    build: {
      sourcemap: false,
      assetsInlineLimit: 0, // Inlined files would be data: URLs, which the policy blocks.
      chunkSizeWarningLimit: 1000, // three.js, which loads on its own after the page.
    },
    test: { environment: "jsdom", setupFiles: "./test/setup.ts" },
  };
});
