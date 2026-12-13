import type { JsonAssertion } from "@ispeachy/contracts";

// No JSONPath, expression evaluator, property mutation or recursive traversal.
function selected(root: unknown, pointer: string): { present: boolean; value?: unknown } {
  let value: unknown = root;
  if (pointer === "") return { present: true, value };
  for (const escaped of pointer.slice(1).split("/")) {
    const key = escaped.replace(/~1/g, "/").replace(/~0/g, "~");
    if (value === null || typeof value !== "object") return { present: false };
    if (Array.isArray(value) && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length))
      return { present: false };
    if (!Object.hasOwn(value, key)) return { present: false };
    value = (value as Record<string, unknown>)[key];
  }
  return { present: true, value };
}

export function checkJsonAssertions(
  text: string,
  assertions: JsonAssertion[],
): "match" | "mismatch" | "invalid" | "limit" {
  if (new TextEncoder().encode(text).length > 65536) return "limit";
  // Bound nesting BEFORE JSON.parse; braces within escaped strings are not structural.
  let depth = 0,
    quoted = false,
    escaped = false;
  for (const char of text) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{" || char === "[") {
      if (++depth > 32) return "limit";
    } else if (char === "}" || char === "]") depth--;
  }
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return "invalid";
  }
  const pending: unknown[] = [root];
  let visited = 0;
  while (pending.length) {
    const value = pending.pop();
    if (++visited > 4096) return "limit";
    if (typeof value === "number" && !Number.isFinite(value)) return "invalid";
    if (value !== null && typeof value === "object") {
      const children = Object.values(value);
      if (visited + pending.length + children.length > 4096) return "limit";
      for (const child of children) pending.push(child);
    }
  }
  for (const assertion of assertions) {
    const result = selected(root, assertion.pointer);
    switch (assertion.operator) {
      case "exists":
        if (!result.present) return "mismatch";
        break;
      case "notExists":
        if (result.present) return "mismatch";
        break;
      case "equals":
        if (!result.present || result.value !== assertion.value) return "mismatch";
        break;
      case "notEquals":
        if (!result.present || result.value === assertion.value) return "mismatch";
        break;
    }
  }
  return "match";
}
