import { cpSync } from "node:fs";
const assets =
  process.env.ISPEACHY_TARGET === "node"
    ? "apps/web/dist/client"
    : "apps/web/.cloudflare/output/v1/workers/default/assets";
cpSync("apps/docs/.vitepress/dist", assets + "/docs", { recursive: true });
