import { connect, checkServerIdentity } from "node:tls";
import { isIP } from "node:net";
import {
  monitorInput,
  summarizeTls,
  type MonitorInput,
  type Observation,
  type TlsResult,
} from "@ispeachy/contracts";
import { publicUrl, ExecutionError } from "./index";
import { publicAddresses } from "./node-dns";

export async function executeTls(
  input: MonitorInput,
  external?: AbortSignal,
): Promise<Observation> {
  const parsed = monitorInput.safeParse(input);
  const config = parsed.success ? parsed.data : undefined;
  if (!config || config.type !== "tls" || !config.host || !config.port)
    throw new ExecutionError("Invalid TLS configuration");
  let host: string;
  try {
    const value =
      config.host.includes(":") && !config.host.startsWith("[") ? `[${config.host}]` : config.host;
    host = publicUrl(`http://${value}`)
      .hostname.replace(/^\[|\]$/g, "")
      .replace(/\.$/, "");
  } catch {
    throw new ExecutionError("TLS destination is not permitted");
  }
  const started = performance.now(),
    controller = new AbortController();
  const signal = external ? AbortSignal.any([external, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), config.timeout * 1000);
  let policyMs = 0,
    connecting = false;
  const observation = (tls: TlsResult): Observation => {
    const observedAt = Date.now(),
      totalMs = Math.max(0, performance.now() - started);
    return {
      ...summarizeTls(tls, config, observedAt),
      tls,
      observedAt,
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
      throw new ExecutionError("TLS DNS lookup unavailable");
    } finally {
      policyMs = Math.max(0, performance.now() - started);
    }
    signal.throwIfAborted();
    connecting = true;
    const certificate = await new Promise<{ validFrom: number; validUntil: number }>(
      (resolve, reject) => {
        // Connect only to the screened numeric address. Preserve SNI and verify the ORIGINAL
        // hostname/IP, not the numeric transport destination. Never disable authorization.
        const socket = connect({
          host: address.address,
          port: config.port!,
          servername: isIP(host) ? undefined : host,
          rejectUnauthorized: true,
          minVersion: "TLSv1.2",
          checkServerIdentity: (_name, cert) => checkServerIdentity(host, cert),
        });
        const abort = () => {
          socket.destroy();
          reject(new DOMException("Aborted", "AbortError"));
        };
        signal.addEventListener("abort", abort, { once: true });
        socket.once("close", () => {
          signal.removeEventListener("abort", abort);
          reject(Object.assign(new Error("TLS connection closed"), { code: "ECONNRESET" }));
        });
        socket.once("error", (error) => {
          socket.destroy();
          reject(error);
        });
        socket.once("secureConnect", () => {
          try {
            if (!socket.authorized)
              throw Object.assign(new Error("Untrusted chain"), { code: "CERT_UNTRUSTED" });
            const peer = socket.getPeerCertificate();
            const validFrom = Date.parse(peer.valid_from),
              validUntil = Date.parse(peer.valid_to);
            if (
              !Number.isFinite(validFrom) ||
              !Number.isFinite(validUntil) ||
              validUntil <= validFrom
            )
              throw Object.assign(new Error("Invalid certificate dates"), {
                code: "CERT_UNTRUSTED",
              });
            resolve({ validFrom, validUntil });
          } catch (error) {
            reject(error);
          } finally {
            socket.destroy();
          }
        });
      },
    );
    signal.throwIfAborted();
    return observation({ state: "verified", ...certificate });
  } catch (error) {
    if (external?.aborted) throw new ExecutionError("Probe execution cancelled");
    if (controller.signal.aborted) {
      if (!connecting) throw new ExecutionError("TLS DNS lookup timed out");
      return observation({ state: "timeout" });
    }
    if (error instanceof ExecutionError) throw error;
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (code === "ERR_TLS_CERT_ALTNAME_INVALID") return observation({ state: "hostname" });
    if (code === "CERT_HAS_EXPIRED") return observation({ state: "expired" });
    if (code === "CERT_NOT_YET_VALID") return observation({ state: "not-yet-valid" });
    if (
      [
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
      ].includes(code)
    )
      return observation({ state: "invalid" });
    if (["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH"].includes(code))
      return observation({ state: "connection" });
    if (
      [
        "EPROTO",
        "ERR_TLS_HANDSHAKE_TIMEOUT",
        "ERR_SSL_WRONG_VERSION_NUMBER",
        "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION",
        "ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE",
        "ERR_SSL_SSLV3_ALERT_BAD_CERTIFICATE",
        "ERR_SSL_NO_SUITABLE_KEY_SHARE",
        "ERR_SSL_DH_KEY_TOO_SMALL",
        "ERR_SSL_UNSUPPORTED_PROTOCOL",
      ].includes(code)
    )
      return observation({ state: "handshake" });
    throw new ExecutionError("TLS execution unavailable");
  } finally {
    clearTimeout(timer);
  }
}
