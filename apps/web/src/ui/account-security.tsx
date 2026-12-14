import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiKeyScopes } from "@ispeachy/contracts";
import { Button, Separator } from "@ispeachy/ui";
import { api, post } from "../lib/api";
import { Field, ValidatedForm } from "./form";
import { useI18n } from "./i18n";

type Setup = { totpURI: string; backupCodes: string[] };
function SecondFactor({ enabled }: { enabled: boolean }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  async function submit(form: HTMLFormElement) {
    const values = new FormData(form);
    setPending(true);
    setError(null);
    try {
      const base = "/api/auth/two-factor/";
      if (!enabled && !setup) {
        setSetup(await post<Setup>(base + "enable", { password: values.get("password") }));
        return;
      }
      if (setup) await post(base + "verify-totp", { code: String(values.get("code")).trim() });
      else await post(base + "disable", { password: values.get("password") });
      form.reset();
      setSetup(null);
      await client.invalidateQueries({ queryKey: ["session"] });
    } catch {
      setError(new Error(t("Check your password or code and try again.")));
    } finally {
      setPending(false);
    }
  }
  return (
    <ValidatedForm
      className="space-y-3 max-w-lg"
      error={error}
      onSubmit={(event) => void submit(event.currentTarget)}
    >
      <h2 className="font-medium">{t("Two-factor authentication")}</h2>
      {setup ? (
        <>
          <p>
            {t(
              "Enter this setup key in your authenticator app. Save the single-use recovery codes before confirming.",
            )}
          </p>
          <code className="block break-all select-all" tabIndex={0}>
            {new URL(setup.totpURI).searchParams.get("secret")}
          </code>
          <h3>{t("Recovery codes")}</h3>
          <code className="block whitespace-pre-wrap select-all" tabIndex={0}>
            {setup.backupCodes.join("\n")}
          </code>
          <Field key="code" label={t("Authenticator code")} name="code" required />
        </>
      ) : (
        <Field key="password" label={t("Password")} type="password" name="password" required />
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>
          {enabled
            ? t("Disable two-factor authentication")
            : setup
              ? t("Confirm setup")
              : t("Set up two-factor authentication")}
        </Button>
        {setup && (
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => {
              setSetup(null);
              setError(null);
            }}
          >
            {t("Cancel")}
          </Button>
        )}
      </div>
    </ValidatedForm>
  );
}
const path = "/api/v1/api-keys";
type KeyInfo = {
  id: string;
  name: string;
  scopes: string[];
  expiresAt: string;
  lastRequest: string | null;
};
export function AccountSecurity({ enabled }: { enabled: boolean }) {
  const { t, language } = useI18n();
  const keys = useQuery({ queryKey: ["api-keys"], queryFn: () => api<{ items: KeyInfo[] }>(path) });
  const [secret, setSecret] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  async function change(input: FormData | string) {
    setPending(true);
    setError(null);
    try {
      if (typeof input === "string") await api(path + "/" + input, { method: "DELETE" });
      else {
        const scopes = input.getAll("scopes");
        if (!scopes.length) throw new Error(t("Select at least one permission."));
        const created = await post<{ key: string }>(path, {
          name: input.get("name"),
          days: Number(input.get("days")),
          scopes,
        });
        setSecret(created.key);
      }
      await keys.refetch();
    } catch (err) {
      setError(err as Error);
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <SecondFactor enabled={enabled} />
      <Separator />
      <section className="space-y-4 text-sm">
        <h2 className="text-base font-medium">{t("API keys")}</h2>
        {secret ? (
          <div className="space-y-3" role="status">
            <p>{t("Save this key now. It cannot be shown again.")}</p>
            <code className="block break-all select-all" tabIndex={0}>
              {secret}
            </code>
            <Button onClick={() => setSecret("")}>{t("Dismiss")}</Button>
          </div>
        ) : (
          <ValidatedForm
            className="space-y-3 max-w-lg"
            error={error}
            onSubmit={(event) => void change(new FormData(event.currentTarget))}
          >
            <Field name="name" label={t("Name")} required />
            <Field
              name="days"
              label={t("Valid for (days)")}
              type="number"
              min={1}
              max={365}
              defaultValue={30}
              required
            />
            <fieldset className="space-y-2">
              <legend>{t("Read permissions")}</legend>
              {apiKeyScopes.map((scope) => (
                <label key={scope} className="flex items-center gap-2">
                  <input type="checkbox" name="scopes" value={scope} />
                  {scope}
                </label>
              ))}
            </fieldset>
            <Button disabled={pending} type="submit">
              {t("Create key")}
            </Button>
          </ValidatedForm>
        )}
        {keys.error && <p role="alert">{t("Request failed")}</p>}
        {keys.data?.items.map((item) => (
          <div
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-2 border-t pt-3"
          >
            <div className="space-y-1">
              <strong className="break-all">{item.name}</strong>
              <p>{item.scopes.join(", ")}</p>
              <p>
                {t("Expires")}: {new Date(item.expiresAt).toLocaleString(language)} ·{" "}
                {t("Last used")}:{" "}
                {item.lastRequest ? new Date(item.lastRequest).toLocaleString(language) : "—"}
              </p>
            </div>
            <Button
              variant="outline"
              disabled={pending || !!secret}
              aria-label={t("Revoke {name}", { name: item.name })}
              onClick={() => {
                if (window.confirm(t("Revoke {name}", { name: item.name }))) void change(item.id);
              }}
            >
              {t("Revoke")}
            </Button>
          </div>
        ))}
      </section>
    </>
  );
}
