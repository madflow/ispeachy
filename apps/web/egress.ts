import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { serve } from "@hono/node-server";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { nodeFetch } from "@ispeachy/probes/node";
import { ExecutionError } from "@ispeachy/probes";
const token = process.env.EGRESS_GATEWAY_TOKEN;
if (!token || token.length < 32) throw new Error("Set a 32+ character EGRESS_GATEWAY_TOKEN");
const app = new Hono();
app.use("*", bodyLimit({ maxSize: 65536 }));
let active = 0;
app.post("/fetch", async (c) => {
  const supplied = Buffer.from(c.req.header("authorization") ?? ""),
    expected = Buffer.from("Bearer " + token);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
    return c.json({ error: "Unauthorized" }, 401);
  if (active >= 6) return c.json({ error: "Busy" }, 503);
  const input = z
    .object({
      url: z.string().url().max(2048),
      method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]),
      headers: z.record(z.string(), z.string()),
      body: z.string().max(16384).nullable(),
    })
    .parse(await c.req.json());
  active++;
  try {
    const response = await nodeFetch(input.url, {
      method: input.method,
      headers: input.headers,
      body: ["GET", "HEAD"].includes(input.method) ? undefined : input.body,
      signal: AbortSignal.timeout(10000),
    });
    return c.json({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: await response.text(),
    });
  } catch (error) {
    if (error instanceof ExecutionError) return c.json({ error: "policy" }, 400);
    return c.json({ error: "connection" });
  } finally {
    active--;
  }
});
app.onError((_err, c) => c.json({ error: "Invalid request" }, 400));
serve({ fetch: app.fetch, hostname: "127.0.0.1", port: Number(process.env.EGRESS_PORT) || 3001 });
console.log("Pinned-DNS egress listening on loopback; expose only through an HTTPS reverse proxy.");
