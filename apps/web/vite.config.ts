import { defineConfig, loadEnv } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { resolve, isAbsolute } from "node:path";
export default defineConfig(({ command }) => {
  const target = process.env.ISPEACHY_TARGET ?? (command === "serve" ? "node" : "cloudflare");
  const root = fileURLToPath(new URL("../../", import.meta.url));
  for (const [name, value] of Object.entries(loadEnv("development", root, "")))
    process.env[name] ??=
      name === "DATABASE_PATH" && !isAbsolute(value) ? resolve(root, value) : value;
  return {
    // Tests and builds must not replace the prebundles of a running dev server.
    cacheDir:
      process.env.ISPEACHY_VITE_CACHE_DIR ??
      resolve(root, "apps/web/node_modules/.vite", `${command}-${target}`),
    resolve: {
      dedupe: ["react", "react-dom"],
      alias: {
        "#runtime": fileURLToPath(
          new URL(
            target === "node"
              ? "./src/backend/node-runtime.ts"
              : "./src/backend/cloudflare-runtime.ts",
            import.meta.url,
          ),
        ),
      },
    },
    optimizeDeps: {
      include: [
        "react",
        "react-dom",
        "react-dom/client",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "@ispeachy/ui > @base-ui/react/alert-dialog",
        "recharts",
      ],
    },
    plugins: [
      ...(target === "cloudflare"
        ? [
            cloudflare({
              viteEnvironment: { name: "ssr" },
              types: { generate: false },
              remoteBindings: false,
            }),
          ]
        : []),
      tanstackStart(),
      react(),
      tailwind(),
    ],
    server: {
      port: 3000,
      proxy: process.env.ISPEACHY_DEV_DOCS_URL
        ? { "/docs": { target: process.env.ISPEACHY_DEV_DOCS_URL, ws: true } }
        : undefined,
    },
  };
});
