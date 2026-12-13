import { createConnection, isIP, type Socket } from "node:net";
import { connect as tlsConnect, checkServerIdentity } from "node:tls";
import WebSocket from "ws";
import {
  monitorInput,
  summarizeWebSocket,
  type MonitorInput,
  type Observation,
  type WebSocketResult,
} from "@ispeachy/contracts";
import { ExecutionError, publicUrl } from "./index";
import { publicAddresses } from "./node-dns";

export async function executeWebSocket(
  input: MonitorInput,
  external?: AbortSignal,
): Promise<Observation> {
  const parsed = monitorInput.safeParse(input);
  if (!parsed.success || parsed.data.type !== "websocket")
    throw new ExecutionError("Invalid WebSocket configuration");
  const config = parsed.data;
  let url: URL, host: string;
  try {
    url = new URL(config.url!);
    const screened = new URL(url.href);
    screened.protocol = url.protocol === "wss:" ? "https:" : "http:";
    screened.port = ""; // Reuse host policy, not HTTP's standard-port restriction.
    host = publicUrl(screened.href)
      .hostname.replace(/^\[|\]$/g, "")
      .replace(/\.$/, "");
  } catch {
    throw new ExecutionError("WebSocket destination is not permitted");
  }
  const started = performance.now(),
    controller = new AbortController();
  const signal = external ? AbortSignal.any([external, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), config.timeout * 1000);
  let policyMs = 0,
    connecting = false,
    opened = false;
  const observation = (result: WebSocketResult): Observation => {
    const summary = summarizeWebSocket(result, config);
    if (!summary) throw new ExecutionError("Invalid WebSocket outcome");
    const totalMs = Math.max(0, performance.now() - started);
    return {
      ...summary,
      websocket: result,
      observedAt: Date.now(),
      latency: Math.max(0, totalMs - policyMs),
      timing: { totalMs, policyMs },
    };
  };
  try {
    signal.throwIfAborted();
    let address;
    try {
      [address] = await publicAddresses(host, signal);
    } catch (error) {
      if (error instanceof ExecutionError) throw error;
      throw new ExecutionError("WebSocket DNS lookup unavailable");
    } finally {
      policyMs = Math.max(0, performance.now() - started);
    }
    signal.throwIfAborted();
    connecting = true;
    const result = await new Promise<WebSocketResult>((resolve, reject) => {
      let client: WebSocket | undefined,
        transport: Socket | undefined,
        done = false,
        bytes = 0,
        controls = 0;
      const finish = (result?: WebSocketResult, error?: unknown) => {
        if (done) return;
        done = true;
        signal.removeEventListener("abort", abort);
        // Immediate bounded teardown; never wait for a remote close handshake.
        client?.terminate();
        transport?.destroy();
        if (result) resolve(result);
        else reject(error);
      };
      const abort = () => finish(undefined, new DOMException("Aborted", "AbortError"));
      signal.addEventListener("abort", abort, { once: true });
      try {
        client = new WebSocket(url, {
          followRedirects: false,
          perMessageDeflate: false,
          autoPong: false,
          maxPayload: 65536,
          maxFragments: 32,
          maxBufferedChunks: 64,
          maxHeaderSize: 8192,
          skipUTF8Validation: false,
          createConnection: () => {
            // Do not use the URL's hostname for the transport or allow a second DNS lookup.
            const options = {
              host: address.address,
              family: address.family,
              port: Number(url.port || (url.protocol === "wss:" ? 443 : 80)),
              highWaterMark: 8192,
            };
            transport =
              url.protocol === "wss:"
                ? tlsConnect({
                    ...options,
                    servername: isIP(host) ? undefined : host,
                    rejectUnauthorized: true,
                    minVersion: "TLSv1.2",
                    checkServerIdentity: (_name, cert) => checkServerIdentity(host, cert),
                  })
                : createConnection(options);
            transport.on("data", (chunk: Buffer) => {
              // The HTTP parser can unshift the initial WebSocket head, re-emitting it
              // on this socket. Count only after open to avoid double-counting it.
              // HTTP headers have a separate 8 KiB cap; 88 KiB post-upgrade keeps
              // the combined plaintext response budget at most 96 KiB.
              if (!opened || done) return;
              bytes += chunk.length;
              if (bytes > 90112)
                finish(
                  undefined,
                  new ExecutionError("WebSocket response exceeds execution limits"),
                );
            });
            transport.once("error", (error) => finish(undefined, error));
            return transport;
          },
        });
        client.on("error", (error) => finish(undefined, error));
        client.once("unexpected-response", (request, response) => {
          response.destroy();
          request.destroy();
          finish({ state: "handshake" });
        });
        client.once("open", () => {
          opened = true;
          if (config.wsMode === "handshake") {
            finish({ state: "connected" });
            return;
          }
          if (config.wsSend !== undefined)
            client!.send(config.wsSend, { binary: false, compress: false }, (error) => {
              if (error) finish(undefined, error);
            });
        });
        client.on("message", (data, binary) => {
          if (done) return;
          if (binary) {
            finish({ state: "binary" });
            return;
          }
          const text = data.toString();
          const matched =
            config.wsMatch === "equals"
              ? text === config.wsExpected
              : text.includes(config.wsExpected);
          finish({ state: matched ? "matched" : "mismatch" });
        });
        for (const event of ["ping", "pong"] as const)
          client.on(event, (data: Buffer) => {
            if (done) return;
            if (++controls > 16) {
              finish(undefined, new ExecutionError("WebSocket response exceeds execution limits"));
              return;
            }
            if (event === "ping" && client?.readyState === WebSocket.OPEN)
              client.pong(data, true, (error?: Error) => {
                if (error) finish(undefined, error);
              });
          });
        client.once("close", () => {
          if (opened) finish({ state: "closed" });
          else finish({ state: "connection" });
        });
      } catch (error) {
        finish(undefined, error);
      }
    });
    signal.throwIfAborted();
    return observation(result);
  } catch (error) {
    if (external?.aborted) throw new ExecutionError("Probe execution cancelled");
    if (controller.signal.aborted) {
      if (!connecting) throw new ExecutionError("WebSocket DNS lookup timed out");
      return observation({ state: "timeout" });
    }
    if (error instanceof ExecutionError) throw error;
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (
      [
        "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH",
        "WS_ERR_UNSUPPORTED_DATA_PAYLOAD_LENGTH",
        "WS_ERR_TOO_MANY_BUFFERED_PARTS",
        "HPE_HEADER_OVERFLOW",
      ].includes(code)
    )
      throw new ExecutionError("WebSocket response exceeds execution limits");
    if (
      ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "EPIPE"].includes(
        code,
      )
    )
      return observation({ state: "connection" });
    if (
      [
        "ERR_TLS_CERT_ALTNAME_INVALID",
        "CERT_HAS_EXPIRED",
        "CERT_NOT_YET_VALID",
        "DEPTH_ZERO_SELF_SIGNED_CERT",
        "SELF_SIGNED_CERT_IN_CHAIN",
        "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
        "UNABLE_TO_GET_ISSUER_CERT",
        "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
        "CERT_UNTRUSTED",
        "CERT_REJECTED",
        "INVALID_CA",
        "CERT_SIGNATURE_FAILURE",
        "PATH_LENGTH_EXCEEDED",
        "EPROTO",
        "ERR_SSL_WRONG_VERSION_NUMBER",
        "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION",
        "ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE",
        "ERR_SSL_NO_SUITABLE_KEY_SHARE",
        "ERR_SSL_DH_KEY_TOO_SMALL",
        "ERR_SSL_UNSUPPORTED_PROTOCOL",
      ].includes(code)
    )
      return observation({ state: "tls" });
    if (code.startsWith("WS_ERR_")) return observation({ state: "protocol" });
    // ws uses fixed errors without codes for invalid Upgrade/Accept/subprotocol/extensions.
    // Classify only reviewed messages; never persist any remote diagnostic or response body.
    if (
      !opened &&
      error instanceof Error &&
      [
        "Invalid Upgrade header",
        "Invalid Sec-WebSocket-Accept header",
        "Server sent a subprotocol but none was requested",
        "Server sent no subprotocol",
        "Invalid Sec-WebSocket-Extensions header",
        "Server sent a Sec-WebSocket-Extensions header but no extension was requested",
      ].includes(error.message)
    )
      return observation({ state: "handshake" });
    throw new ExecutionError("WebSocket execution unavailable");
  } finally {
    clearTimeout(timer);
  }
}
