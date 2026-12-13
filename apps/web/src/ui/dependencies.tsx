import { useI18n } from "./i18n";
import { useState, useRef, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { MonitorDependenciesView, MonitorView } from "@ispeachy/contracts";
import { Button, Checkbox } from "@ispeachy/ui";
import { api } from "../lib/api";
export function Dependencies({ id }: { id: string }) {
  const { t } = useI18n();

  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["dependencies", id],
    queryFn: () => api<MonitorDependenciesView>("/api/v1/monitors/" + id + "/dependencies"),
    refetchInterval: 30000,
  });
  const monitors = useQuery({
    queryKey: ["monitors"],
    queryFn: () => api<{ items: MonitorView[] }>("/api/v1/monitors"),
  });
  const [draft, setDraft] = useState<string[] | null>(null),
    [saving, setSaving] = useState(false),
    [error, setError] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [],
  );
  const selected = draft ?? query.data?.parentIds ?? [];
  return (
    <section className="space-y-3" aria-label={t("Monitor dependencies")}>
      <h2 className="font-semibold">{t("Alert dependencies")}</h2>
      <p className="text-sm text-muted-foreground">
        {t(
          "Checks, history and incidents continue. Alerts wait while any selected parent is freshly confirmed DOWN. Paused, stale or maintenance parents do not block alerts. Up to 10 parents; cycles are rejected.",
        )}
      </p>
      {query.data?.blockingIds.length ? (
        <p role="status">
          {t(
            query.data.blockingIds.length === 1
              ? "{count} parent monitor is blocking alerts."
              : "{count} parent monitors are blocking alerts.",
            { count: query.data.blockingIds.length },
          )}
        </p>
      ) : null}
      {(error || query.error || monitors.error) && (
        <p role="alert">
          {error ? t(error) : t("Could not load dependencies; refresh before editing.")}
        </p>
      )}
      <Button
        variant="outline"
        disabled={saving}
        onClick={() => {
          void query.refetch();
          void monitors.refetch();
        }}
      >
        {t("Refresh dependencies")}
      </Button>
      {query.data && monitors.data && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (pending.current) return;
            const controller = new AbortController();
            pending.current = controller;
            setSaving(true);
            setError(null);
            try {
              await api("/api/v1/monitors/" + id + "/dependencies", {
                method: "PUT",
                body: JSON.stringify({ parentIds: selected }),
                signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
              });
              if (pending.current !== controller) return;
              setDraft(null);
              await client.invalidateQueries({ queryKey: ["dependencies", id] });
            } catch (cause) {
              if (pending.current === controller)
                setError(
                  (cause instanceof Error ? cause.message : "Could not save") +
                    ". Saving may have completed; refresh before retrying.",
                );
            } finally {
              if (pending.current === controller) {
                pending.current = null;
                setSaving(false);
              }
            }
          }}
        >
          <fieldset
            disabled={saving || Boolean(query.error) || Boolean(monitors.error)}
            className="space-y-2"
          >
            <legend className="sr-only">{t("Parent monitors")}</legend>
            {monitors.data.items
              .filter((m) => m.id !== id)
              .map((m) => (
                <label key={m.id} className="flex items-center gap-2">
                  <Checkbox
                    aria-label={t("Parent: {name}", { name: m.name })}
                    checked={selected.includes(m.id)}
                    disabled={!selected.includes(m.id) && selected.length >= 10}
                    onCheckedChange={(checked) =>
                      setDraft(checked ? [...selected, m.id] : selected.filter((p) => p !== m.id))
                    }
                  />
                  {m.name}
                </label>
              ))}
            {!monitors.data.items.some((m) => m.id !== id) && (
              <p>{t("Create another monitor to choose a parent.")}</p>
            )}
            <Button type="button" variant="outline" onClick={() => setDraft([])}>
              {t("Clear parents")}
            </Button>
            <Button type="submit" disabled={saving || draft === null}>
              {t("Save dependencies")}
            </Button>
          </fieldset>
        </form>
      )}
    </section>
  );
}
