import { cpSync } from "node:fs";
cpSync("apps/docs/.vitepress/dist", "apps/web/dist/client/docs", { recursive: true });
