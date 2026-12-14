import { test, expect } from "./fixtures";
test.use({ trace: "off", screenshot: "off", video: "off" });
async function language(page: import("@playwright/test").Page, name: "Deutsch" | "English") {
  await page.getByRole("combobox", { name: "Language / Sprache", exact: true }).click();
  await page.getByRole("option", { name, exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "Language / Sprache", exact: true }),
  ).toContainText(name);
}
async function expectNoPreferences(dialog: import("@playwright/test").Locator) {
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("combobox", { name: /^(Language \/ Sprache|Theme|Design)$/ }),
  ).toHaveCount(0);
}
test("Settings supports keyboard API key management and shows limits in both languages", async ({
  page,
}) => {
  await page.goto("/settings");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Two-factor authentication" })).toBeVisible();
  const keyName = page.getByLabel("Name", { exact: true });
  await keyName.fill("Keyboard test");
  await page.getByRole("checkbox", { name: "monitors:read" }).press("Space");
  const terms = page.getByRole("main").locator("dl dt");
  await expect(page.getByRole("heading", { name: "Limits and retention" })).toBeVisible();
  await expect(terms).toHaveText([
    "Monitor capacity",
    "Detailed observations",
    "Hourly history",
    "Incident history",
  ]);

  await language(page, "Deutsch");
  await expect(page.getByRole("heading", { name: "Zwei-Faktor-Authentifizierung" })).toBeVisible();
  await expect(keyName).toHaveValue("Keyboard test");
  await page.getByRole("button", { name: "Schlüssel erstellen" }).press("Enter");
  await page.getByRole("button", { name: "Schließen", exact: true }).press("Enter");
  const revoke = page.getByRole("button", { name: "Keyboard test widerrufen" });
  page.once("dialog", (dialog) => dialog.accept());
  await revoke.press("Enter");
  await expect(revoke).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Kapazität und Aufbewahrung" })).toBeVisible();
  await expect(terms).toHaveText([
    "Monitorkapazität",
    "Detaillierte Messungen",
    "Stündlicher Verlauf",
    "Vorfallverlauf",
  ]);
});
test("German login, navigation, accessible validation and cross-tab switching preserve private drafts and machine values", async ({
  page,
  context,
}) => {
  const hydration: string[] = [];
  page.on("console", (message) => {
    if (/hydration|hydrated|did not match/i.test(message.text())) hydration.push(message.text());
  });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("heading", { name: "Welcome back", exact: true })).toBeVisible();
  await language(page, "Deutsch");
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await page.getByLabel("E-Mail", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Anmelden", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitore", exact: true })).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Hauptnavigation", exact: true }),
  ).toBeVisible();
  const preferencesTab = await context.newPage();
  await preferencesTab.goto(page.url());
  await page.getByRole("button", { name: "Monitor hinzufügen", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expectNoPreferences(dialog);
  await expect(dialog.getByLabel("Fehlschläge bis AUSFALL")).toHaveValue("2");
  await expect(dialog.getByLabel("Erfolge bis zur Wiederherstellung")).toHaveValue("1");
  await expect(dialog.getByLabel("Wiederholungsintervall (Sekunden)")).toHaveValue("");
  await page.getByLabel("Name", { exact: true }).fill("Settings");
  await page.getByLabel("URL", { exact: true }).fill("https://example.com/localization");
  await page.getByRole("button", { name: "Erweiterte HTTP-Einstellungen", exact: true }).click();
  await page.getByLabel("Header (JSON)", { exact: true }).fill("not-json-private");
  await page.getByLabel("Anfrageinhalt", { exact: true }).fill("private-request-body");
  await page.getByRole("button", { name: "Monitor speichern", exact: true }).click();
  await expect(
    dialog.getByText("Gib Header als JSON-Objekt mit Textwerten ein.", { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByLabel("Header (JSON)", { exact: true })).toBeFocused();
  await language(preferencesTab, "English");
  await expect(page.getByLabel("Headers (JSON)", { exact: true })).toHaveValue("not-json-private");
  await expect(page.getByLabel("Request body", { exact: true })).toHaveValue(
    "private-request-body",
  );
  await expect(
    dialog.getByText("Enter headers as a JSON object with text values.", { exact: true }).first(),
  ).toBeVisible();
  await page
    .getByLabel("Headers (JSON)", { exact: true })
    .fill('{"Authorization":"private-locale-token"}');
  await language(preferencesTab, "Deutsch");
  await page.getByRole("button", { name: "Monitor speichern", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  const list = (await (await page.request.get("/api/v1/monitors")).json()) as {
    items: { id: string; name: string }[];
  };
  const monitor = list.items.find((m) => m.name === "Settings")!;
  expect(monitor).toBeTruthy();
  await expect(page.getByRole("link", { name: /Settings HTTP/ })).toBeVisible();
  const detail = (await (await page.request.get("/api/v1/monitors/" + monitor.id)).json()) as {
    config: { type: string; headers: unknown; body: string };
  };
  expect(detail.config).toMatchObject({
    type: "http",
    headers: { Authorization: "private-locale-token" },
    body: "private-request-body",
  });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await expect(page.getByRole("heading", { name: "Monitore", exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("ispeachy.locale"))).toBe("de");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("private-");
  expect(hydration).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.getByRole("button", { name: "Seitenleiste umschalten", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Seitenleiste", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Wartung", exact: true }).click();
  await page.getByRole("button", { name: "Wartung planen", exact: true }).click();
  await expectNoPreferences(dialog);
  await page.getByRole("combobox", { name: "Zeitplantyp", exact: true }).click();
  await page.getByRole("option", { name: "Wiederkehrend", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "Montag", exact: true })).toBeChecked();
  await page.getByLabel("Zeitzone", { exact: true }).fill("Europe/Berlin");
  await language(preferencesTab, "English");
  await expect(page.getByLabel("Timezone", { exact: true })).toHaveValue("Europe/Berlin");
  await expect(page.getByRole("checkbox", { name: "Monday", exact: true })).toBeChecked();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  const origin = new URL(page.url()).origin;
  expect(
    (await page.request.delete("/api/v1/monitors/" + monitor.id, { headers: { origin } })).ok(),
  ).toBe(true);
});
test("public status chrome and German measurements do not translate owner content or API codes", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  const origin = new URL(page.url()).origin;
  const data = {
    slug: "localized-public",
    title: "Settings",
    description: "Notifications",
    published: true,
    monitorIds: [],
  };
  const created = (await (
    await page.request.post("/api/v1/pages", { headers: { origin }, data })
  ).json()) as { id: string };
  await page.route("**/api/public/status/localized-public", (route) =>
    route.fulfill({
      json: {
        title: data.title,
        description: data.description,
        incident: "Maintenance",
        monitors: [
          {
            id: "public-id",
            name: "Monitors",
            status: "up",
            paused: false,
            latency: 1234.56,
            uptime: 99.5,
            history: [],
          },
        ],
      },
    }),
  );
  await page.goto("/status/localized-public");
  await language(page, "Deutsch");
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  await expect(page.getByText("Notifications", { exact: true })).toBeVisible();
  await expect(page.getByText("Maintenance", { exact: true })).toBeVisible();
  await expect(page.getByText("Alle Systeme betriebsbereit", { exact: true })).toBeVisible();
  await expect(page.getByText(/99,50% Verfügbarkeit.*1\.234,6 ms/)).toBeVisible();
  await language(page, "English");
  await expect(page.getByText(/99.50% uptime.*1,234.6 ms/)).toBeVisible();
  expect(
    (await page.request.delete("/api/v1/pages/" + created.id, { headers: { origin } })).ok(),
  ).toBe(true);
});
test("invalid preferences, denied storage and cross-tab changes fail safely without reload or requests", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("ispeachy.locale", "fr");
    Object.defineProperty(Storage.prototype, "setItem", {
      value() {
        throw new Error("storage denied");
      },
    });
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Welcome back", exact: true })).toBeVisible();
  await language(page, "Deutsch");
  await expect(page.getByRole("heading", { name: "Willkommen zurück", exact: true })).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new StorageEvent("storage", { key: "ispeachy.locale", newValue: "en" })),
  );
  await expect(page.getByRole("heading", { name: "Welcome back", exact: true })).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new StorageEvent("storage", { key: "ispeachy.locale", newValue: "de" })),
  );
  await expect(page.getByRole("heading", { name: "Willkommen zurück", exact: true })).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(
      new StorageEvent("storage", { key: "ispeachy.locale", newValue: "<script>" }),
    ),
  );
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
});

test("cross-tab language switching keeps enrollment secrets ephemeral and setup commands unchanged", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.com");
  await page.getByLabel("Password", { exact: true }).fill("e2e-admin-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monitors", exact: true })).toBeVisible();
  await language(page, "Deutsch");
  const preferencesTab = await context.newPage();
  await preferencesTab.goto(page.url());
  await page.getByRole("link", { name: "Agenten", exact: true }).click();
  await page.getByRole("button", { name: "Agent hinzufügen", exact: true }).click();
  await expectNoPreferences(page.getByRole("dialog"));
  await page.getByLabel("Name", { exact: true }).fill("Notifications");
  await page.getByRole("button", { name: "Agent erstellen", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Registrierungsanleitung", exact: true }),
  ).toBeVisible();
  const token = await page.getByLabel("Registrierungstoken", { exact: true }).inputValue();
  expect(token.startsWith("ae1_")).toBe(true);
  const commands = await page.getByLabel("Registrierungsbefehle", { exact: true }).innerText();
  expect(commands.includes("AGENT_SERVER_URL")).toBe(true);
  expect(commands.includes(token)).toBe(false);
  await language(preferencesTab, "English");
  await expect(page.getByLabel("Enrollment token", { exact: true })).toBeVisible();
  expect((await page.getByLabel("Enrollment token", { exact: true }).inputValue()) === token).toBe(
    true,
  );
  expect(
    (await page.getByLabel("Enrollment commands", { exact: true }).innerText()) === commands,
  ).toBe(true);
  expect(
    await page.evaluate(() => JSON.stringify(localStorage)).then((value) => value.includes(token)),
  ).toBe(false);
  await page.getByRole("button", { name: "Done, close", exact: true }).click();
  const agents = (await (await page.request.get("/api/v1/agents")).json()) as {
    items: { id: string; name: string }[];
  };
  const agent = agents.items.find((a) => a.name === "Notifications")!;
  const origin = new URL(page.url()).origin;
  expect(
    (await page.request.delete("/api/v1/agents/" + agent.id, { headers: { origin } })).ok(),
  ).toBe(true);
});
