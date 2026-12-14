import { dateTime, percent } from "../lib/i18n";
import { useI18n } from "../ui/i18n";
import { Preferences } from "../ui/preferences";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Badge, Card, CardContent } from "@ispeachy/ui";
import { api } from "../lib/api";
import { formatLatency } from "../lib/format";
type Page = {
  title: string;
  description: string;
  incident: string | null;
  monitors: {
    id: string;
    name: string;
    status: string;
    paused: boolean;
    latency: number | null;
    uptime: number | null;
    history: { at: number; status: string }[];
  }[];
};
export const Route = createFileRoute("/status/$slug")({ ssr: false, component: StatusPage });
function StatusPage() {
  const { t, language } = useI18n();

  const { slug } = Route.useParams();
  const { data, error } = useQuery({
    queryKey: ["public", slug],
    queryFn: () => api<Page>("/api/public/status/" + slug),
  });
  if (error)
    return (
      <main className="mx-auto max-w-3xl p-10">
        <Preferences />
        <h1>{t("Status page unavailable")}</h1>
      </main>
    );
  if (!data)
    return (
      <main className="p-10" aria-live="polite">
        {t("Loading status…")}
      </main>
    );
  const healthy = data.monitors.every((m) => m.status === "up" && !m.paused);
  return (
    <main className="mx-auto max-w-3xl px-6 py-16">
      <div className="mb-8 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{t("ISPEACHY / SERVICE STATUS")}</p>
        <Preferences />
      </div>
      <h1 className="text-4xl font-semibold">{data.title}</h1>
      <p className="mt-3 text-muted-foreground">{data.description}</p>
      <div
        className={
          "my-10 rounded-xl p-6 " +
          (healthy
            ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100"
            : "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100")
        }
      >
        {healthy ? t("All systems operational") : t("Some services need attention")}
      </div>
      {data.incident && (
        <div role="status" className="mb-6 rounded-xl border bg-card p-6">
          {data.incident}
        </div>
      )}
      <div className="space-y-4">
        {data.monitors.map((m) => (
          <Card key={m.id}>
            <CardContent className="p-5">
              <div className="flex items-center justify-between">
                <h2 className="font-medium">{m.name}</h2>
                <Badge variant={m.status === "down" ? "destructive" : "secondary"}>
                  {m.paused ? t("Paused") : t(m.status)}
                </Badge>
              </div>
              <div className="my-4 flex h-8 gap-1" aria-label={t("Recent uptime history")}>
                {m.history.map((s) => (
                  <div
                    key={s.at}
                    title={dateTime(s.at, language) + ": " + t(s.status)}
                    className={
                      "min-w-1 flex-1 rounded-sm " +
                      (s.status === "up"
                        ? "bg-emerald-500"
                        : s.status === "down"
                          ? "bg-red-400"
                          : "bg-slate-200 dark:bg-slate-500")
                    }
                  />
                ))}
              </div>
              <p className="text-sm text-muted-foreground">
                {m.uptime === null
                  ? t("Awaiting observations")
                  : t("{value}% uptime", { value: percent(m.uptime, language) })}{" "}
                · {formatLatency(m.latency, language)}
                {t(" ms")}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>
      <footer className="mt-12 border-t pt-5 text-sm text-muted-foreground">
        {t("Powered by Ispeachy · Updates every 30 seconds")}
      </footer>
    </main>
  );
}
