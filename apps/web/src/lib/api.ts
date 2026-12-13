import { validationMessage, type ValidationIssue } from "@ispeachy/contracts/validation";

export class ApiError extends Error {
  constructor(
    message: string,
    public code?: string,
    public details: ValidationIssue[] = [],
  ) {
    super(message);
    this.name = "ApiError";
  }
}
export function fieldError(path: (string | number)[], message: string): ApiError {
  return new ApiError(validationMessage, "VALIDATION", [{ path, message }]);
}
export function parseHeaders(text: string): Record<string, string> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw fieldError(["headers"], "Enter headers as a JSON object with text values.");
  }
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.values(value).some((item) => typeof item !== "string")
  )
    throw fieldError(["headers"], "Enter headers as a JSON object with text values.");
  return value as Record<string, string>;
}
function errorDetails(value: unknown): ValidationIssue[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (item): item is ValidationIssue =>
        item &&
        typeof item === "object" &&
        typeof item.message === "string" &&
        item.message.length <= 250 &&
        Array.isArray(item.path) &&
        item.path.length <= 3 &&
        item.path.every((part: unknown) =>
          typeof part === "string"
            ? part.length <= 64
            : typeof part === "number" && Number.isInteger(part) && part >= 0 && part < 100,
        ),
    )
    .slice(0, 20);
}
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...options,
    headers: {
      "content-type": "application/json",
      ...(options.method === "POST" ? { "idempotency-key": crypto.randomUUID() } : {}),
      ...options.headers,
    },
  });
  const data = (await response.json().catch(() => {
    throw new ApiError("The server returned an unreadable response. Try again.");
  })) as {
    error?: { message?: string; code?: string; details?: unknown };
  } | null;
  if (!response.ok)
    throw new ApiError(
      typeof data?.error?.message === "string" ? data.error.message : "Request failed",
      typeof data?.error?.code === "string" ? data.error.code : undefined,
      errorDetails(data?.error?.details),
    );
  return data as T;
}
export function post<T>(path: string, data: unknown = {}) {
  return api<T>(path, { method: "POST", body: JSON.stringify(data) });
}
