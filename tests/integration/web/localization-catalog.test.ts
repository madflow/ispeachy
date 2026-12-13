import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";
import { german } from "../../../apps/web/src/lib/translations";
it("covers every static translated UI message and validation field label in the German catalog", () => {
  const ui = new URL("../../../apps/web/src/ui/", import.meta.url);
  const routes = new URL("../../../apps/web/src/routes/", import.meta.url);
  const files = [
    ...readdirSync(ui)
      .filter((f) => f.endsWith(".tsx"))
      .map((f) => new URL(f, ui)),
    new URL("status.$slug.tsx", routes),
    new URL("__root.tsx", routes),
  ];
  let uiMessages = 0;
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/\bt\(\s*("(?:[^"\\]|\\.)*")/g)) {
      uiMessages++;
      const key = (JSON.parse(match[1]!) as string).trim();
      expect(Object.hasOwn(german, key), file.pathname + ": " + key).toBe(true);
    }
  }
  const backend = readFileSync(
    new URL("../../../apps/web/src/backend/api.ts", import.meta.url),
    "utf8",
  );
  const diagnostics = [...backend.matchAll(/\bmessage:\s*("(?:[^"\\]|\\.)*")/g)];
  expect(uiMessages).toBeGreaterThan(250);
  expect(diagnostics.length).toBeGreaterThan(20);
  for (const match of diagnostics) {
    const key = JSON.parse(match[1]!) as string;
    expect(Object.hasOwn(german, key), "API diagnostic: " + key).toBe(true);
  }
  const form = readFileSync(new URL("form.tsx", ui), "utf8");
  const labels = form.split("const fieldLabels:")[1]!.split("function fieldLabel")[0]!;
  for (const match of labels.matchAll(/:\s*"([^"]+)"/g))
    expect(Object.hasOwn(german, match[1]!), "Field label: " + match[1]).toBe(true);
});
