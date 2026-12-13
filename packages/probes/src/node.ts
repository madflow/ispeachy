import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { publicUrl, executeHttp, ExecutionError } from "./index";
import { publicAddresses } from "./node-dns";
import { executeTcp } from "./tcp";
import { executeDns } from "./dns";
import { executeTls } from "./tls";
import { executeWebSocket } from "./websocket";
import type { ProbeJob } from "@ispeachy/contracts";
// Connect to the address we validated, preserving the original Host and TLS SNI.
export const nodeFetch: typeof fetch = async (input, init) => {
  const url = publicUrl(input instanceof Request ? input.url : String(input));
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const signal = init?.signal;
  const addresses = await publicAddresses(host, signal ?? undefined).catch((error: unknown) => {
    if (error instanceof ExecutionError) throw error;
    throw new ExecutionError("DNS policy lookup unavailable");
  });
  const selected = addresses[0];
  const outgoingHeaders = new Headers(init?.headers);
  outgoingHeaders.set("accept-encoding", "identity");
  for (const name of ["host", "connection", "content-length", "transfer-encoding"])
    outgoingHeaders.delete(name);
  return new Promise<Response>((resolve, reject) => {
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(
      url,
      {
        method: init?.method ?? "GET",
        headers: Object.fromEntries(outgoingHeaders),
        signal: init?.signal ?? undefined,
        lookup: (_hostname, options, callback) => {
          if (options.all) callback(null, [selected]);
          else callback(null, selected.address, selected.family);
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 262144) response.destroy(new ExecutionError("Response exceeds size limit"));
          else chunks.push(chunk);
        });
        response.on("error", reject);
        response.on("end", () => {
          const headers = new Headers();
          for (const [name, value] of Object.entries(response.headers))
            if (value !== undefined)
              headers.set(name, Array.isArray(value) ? value.join(", ") : value);
          resolve(
            new Response(
              [101, 204, 205, 304].includes(response.statusCode!) ? null : Buffer.concat(chunks),
              { status: response.statusCode, headers },
            ),
          );
        });
      },
    );
    request.on("error", reject);
    if (init?.body) {
      if (typeof init.body !== "string") {
        request.destroy();
        reject(new ExecutionError("Unsupported request body"));
        return;
      }
      request.write(init.body);
    }
    request.end();
  });
};
export async function executeNodeJob(job: ProbeJob, signal?: AbortSignal) {
  if (job.expiresAt <= Date.now()) throw new ExecutionError("Expired probe job");
  if (job.config.type === "tcp") return executeTcp(job.config, signal);
  if (job.config.type === "dns") return executeDns(job.config, signal);
  if (job.config.type === "tls") return executeTls(job.config, signal);
  if (job.config.type === "websocket") return executeWebSocket(job.config, signal);
  if (!["http", "http-json"].includes(job.config.type))
    throw new ExecutionError("Unsupported Node probe type");
  return executeHttp(job.config, { fetcher: nodeFetch, dns: false, signal });
}
