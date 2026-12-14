import { percent, dateTime, clockTime, translate, type Language } from "../lib/i18n";
import { useI18n } from "./i18n";
import { AccountSecurity } from "./account-security";
import { Preferences } from "./preferences";
import { useEffect, useRef, useState } from "react";
import { formatLatency } from "../lib/format";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Check,
  ChevronRight,
  Clock,
  ExternalLink,
  Globe,
  Plus,
  Search,
  X,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
  Badge,
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Empty as EmptyState,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
  SidebarInset,
  SidebarTrigger,
  Button,
  Card,
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
  Select,
  SelectValue,
  SelectContent,
  SelectItem,
  CardContent,
  Dialog,
  DialogTrigger,
  DialogClose,
  DialogFooter,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Label,
  Separator,
} from "@ispeachy/ui";
import type {
  ChannelInput,
  MonitorInput,
  MonitorView,
  JsonAssertion,
  AgentView,
} from "@ispeachy/contracts";
import { api, post, fieldError, parseHeaders } from "../lib/api";
import {
  Field,
  ValidatedForm,
  Input,
  Textarea,
  SelectTrigger,
  Checkbox,
  useFormValidation,
} from "./form";
import { AppSidebar, type Tab } from "./app-sidebar";
import { AgentsPanel } from "./agents";
import { MaintenanceForm, MaintenanceList } from "./maintenance";
import { Dependencies } from "./dependencies";
import { filterMonitors, monitorGroups } from "../lib/monitor-filters";

type Channel = { id: string; name: string; type: string };
type ChannelDetail = { id: string; config: ChannelInput };
type Page = {
  id: string;
  slug: string;
  title: string;
  description: string;
  published: boolean;
  monitorIds: string[];
  incident: string | null;
};
type Incident = {
  id: string;
  monitorId: string;
  startedAt: number;
  resolvedAt: number | null;
  message: string;
};
type History = {
  uptime: number | null;
  samples: { at: number; s: string; ms: number | null; d: number }[];
};
const stamp = (value: number | null, language: Language) =>
  value ? dateTime(value, language) : translate(language, "Not yet checked");

function ErrorNote({ error }: { error: Error | null | undefined }) {
  const { t } = useI18n();

  const validation = useFormValidation();
  if (error && validation?.submittedError === error) return null;
  return error ? (
    <Alert variant="destructive">
      <AlertDescription>{t(error.message)}</AlertDescription>
    </Alert>
  ) : null;
}
function Empty({ title, description }: { title: string; description: string }) {
  return (
    <EmptyState className="border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Activity />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </EmptyState>
  );
}
function State({ monitor }: { monitor: MonitorView }) {
  const { t } = useI18n();

  const status = monitor.paused ? "paused" : monitor.status;
  return (
    <span className="inline-flex items-center gap-2 text-sm capitalize">
      <span
        className={
          "size-2 rounded-full " +
          (status === "up"
            ? "bg-emerald-500"
            : status === "down"
              ? "bg-red-500"
              : status === "maintenance"
                ? "bg-blue-400"
                : "bg-slate-400")
        }
      />
      {t(status)}
    </span>
  );
}

function Login() {
  const { t } = useI18n();

  const client = useQueryClient();
  const [challenge, setChallenge] = useState(false);
  const signIn = useMutation({
    gcTime: 0,
    mutationFn: async (form: FormData) => {
      if (challenge) {
        const code = String(form.get("code")).trim();
        await post(
          "/api/auth/two-factor/" + (/^\d{6}$/.test(code) ? "verify-totp" : "verify-backup-code"),
          { code },
        );
        return false;
      }
      const result = await post<{ twoFactorRedirect?: boolean }>("/api/auth/sign-in/email", {
        email: form.get("email"),
        password: form.get("password"),
      });
      return !!result.twoFactorRedirect;
    },
    onSuccess: (required) => {
      if (required) {
        setChallenge(true);
        signIn.reset();
        return;
      }
      return client.invalidateQueries({ queryKey: ["session"] });
    },
  });
  return (
    <main className="grid min-h-svh w-full place-items-center px-6">
      <Card className="w-full max-w-sm py-0">
        <CardContent className="p-8">
          <div className="mb-4 flex justify-end">
            <Preferences />
          </div>
          <div className="mb-8 flex items-center gap-3">
            <span className="grid size-10 place-items-center rounded-xl bg-primary text-primary-foreground">
              <Activity />
            </span>
            <span className="text-xl font-semibold">
              ispeachy<span className="text-primary">.</span>
            </span>
          </div>
          <h1 className="mb-6 text-2xl font-semibold">{t("Welcome back")}</h1>
          <ValidatedForm
            error={signIn.error}
            onSubmit={(e) => {
              e.preventDefault();
              signIn.mutate(new FormData(e.currentTarget));
            }}
            className="space-y-5"
          >
            {challenge ? (
              <Field label={t("Authenticator or recovery code")} name="code" required />
            ) : (
              <>
                <Field label={t("Email")} name="email" type="email" required />
                <Field label={t("Password")} name="password" type="password" required />
              </>
            )}
            {challenge && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setChallenge(false);
                  signIn.reset();
                }}
              >
                {t("Cancel")}
              </Button>
            )}
            <ErrorNote error={signIn.error} />
            <Button type="submit" size="lg" className="w-full" disabled={signIn.isPending}>
              {signIn.isPending ? t("Signing in…") : t("Sign in")}
              <ChevronRight />
            </Button>
          </ValidatedForm>
        </CardContent>
      </Card>
    </main>
  );
}

export function Dashboard({ tab, monitorId }: { tab: Tab; monitorId?: string }) {
  const { t, language } = useI18n();

  const navigate = useNavigate();
  const session = useQuery({
    queryKey: ["session"],
    queryFn: () =>
      api<{ user: { email: string; twoFactorEnabled: boolean } } | null>("/api/auth/get-session"),
    retry: false,
  });
  const [tagFilter, setTagFilter] = useState("all"),
    [groupFilter, setGroupFilter] = useState("all"),
    [groupName, setGroupName] = useState(""),
    [statusFilter, setStatusFilter] = useState<"all" | "paused" | MonitorView["status"]>("all"),
    [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [search, setSearch] = useState(""),
    [modal, setModal] = useState<"monitor" | "channel" | "page" | "maintenance" | null>(null),
    [editing, setEditing] = useState<(MonitorView & { config: MonitorInput }) | null>(null),
    [editingChannel, setEditingChannel] = useState<ChannelDetail | null>(null);
  const client = useQueryClient();
  const monitors = useQuery({
    queryKey: ["monitors"],
    queryFn: () => api<{ items: MonitorView[]; truncated?: boolean }>("/api/v1/monitors"),
    enabled: !!session.data,
  });
  const channels = useQuery({
    queryKey: ["channels"],
    queryFn: () => api<{ items: Channel[] }>("/api/v1/channels"),
    enabled: !!session.data,
  });
  const detail = useQuery({
    queryKey: ["monitor", monitorId],
    queryFn: () => api<MonitorView>("/api/v1/monitors/" + monitorId),
    enabled: !!session.data && !!monitorId,
    retry: false,
  });
  const selected = monitorId ? detail.data : undefined;
  const editChannel = useMutation({
    mutationFn: (id: string) => api<ChannelDetail>("/api/v1/channels/" + id),
    onSuccess: (channel) => {
      setEditingChannel(channel);
      setModal("channel");
    },
  });
  const mutation = useMutation({
    mutationFn: ({
      path,
      data,
      method = "POST",
    }: {
      path: string;
      data?: unknown;
      method?: string;
    }) => api(path, { method, ...(data !== undefined ? { body: JSON.stringify(data) } : {}) }),
    onSuccess: () => client.invalidateQueries(),
  });
  const bulk = useMutation({
    mutationFn: async (
      input: { monitorIds: string[] } & ({ paused: boolean } | { groupName: string | null }),
    ) => {
      try {
        return await api(
          "groupName" in input ? "/api/v1/monitors/bulk-group" : "/api/v1/monitors/bulk-pause",
          {
            method: "POST",
            body: JSON.stringify(input),
            signal: AbortSignal.timeout(10000),
          },
        );
      } catch (error) {
        throw new Error(
          (error instanceof Error ? error.message : "Bulk change failed") +
            ". Refresh monitors before retrying; an uncertain response may have committed.",
        );
      }
    },
    onSuccess: (_, input) => {
      if ("groupName" in input) setGroupName("");
      setSelectedIds([]);
      void client.invalidateQueries({ queryKey: ["monitors"] });
      void client.invalidateQueries({ queryKey: ["monitor"] });
    },
  });
  useEffect(() => setSelectedIds([]), [monitorId, tab]);
  if (session.isPending)
    return (
      <main className="p-12" aria-live="polite">
        {t("Loading Ispeachy…")}
      </main>
    );
  if (session.error)
    return (
      <main className="mx-auto max-w-xl p-12">
        <h1 className="text-2xl">{t("Application unavailable")}</h1>
        <p className="my-4">
          {t("Check database migrations, administrator bootstrap, and server configuration.")}
        </p>
        <ErrorNote error={session.error} />
      </main>
    );
  if (!session.data) return <Login />;
  const items = monitors.data?.items ?? [],
    up = items.filter((m) => m.status === "up" && !m.paused).length,
    down = items.filter((m) => m.status === "down" && !m.paused).length;
  const groups = monitorGroups(items);
  const groupOptions = [
    { value: "all", label: t("All groups") },
    { value: "group:", label: t("Ungrouped") },
    ...Array.from(groups)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, group]) => ({
        value: "group:" + name,
        label: monitors.data?.truncated
          ? name
          : name + " (" + group.count + ") · " + t(group.status),
      })),
  ];
  const currentGroup = groupOptions.some((o) => o.value === groupFilter) ? groupFilter : "all";
  const visible = filterMonitors(
    items,
    search,
    tagFilter === "all" ? null : tagFilter.slice(4),
    statusFilter,
    currentGroup === "all" ? null : currentGroup.slice(6),
  );
  const activeIds = selectedIds.filter((id) => visible.some((m) => m.id === id));
  const close = () => {
    setModal(null);
    setEditing(null);
    setEditingChannel(null);
  };
  const createLabel =
    tab === "Monitors"
      ? "Add monitor"
      : tab === "Notifications"
        ? "Add channel"
        : tab === "Status pages"
          ? "Create status page"
          : tab === "Maintenance"
            ? "Schedule maintenance"
            : null;
  return (
    <>
      <AppSidebar
        tab={tab}
        monitorCount={items.length}
        email={session.data.user.email}
        onSignOut={() => mutation.mutate({ path: "/api/auth/sign-out", data: {} })}
        signingOut={mutation.isPending}
      />
      <SidebarInset className="min-w-0">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <SidebarTrigger aria-label={t("Toggle Sidebar")} />
            <Separator
              orientation="vertical"
              className="h-4 data-[orientation=vertical]:self-center"
            />
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem>
                  <BreadcrumbLink render={<Link to="/monitors" />}>{t("Overview")}</BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  {monitorId ? (
                    <BreadcrumbLink render={<Link to="/monitors" />}>{t(tab)}</BreadcrumbLink>
                  ) : (
                    <BreadcrumbPage>{t(tab)}</BreadcrumbPage>
                  )}
                </BreadcrumbItem>
                {monitorId && (
                  <>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem>
                      <BreadcrumbPage>{selected?.name ?? t("Monitor")}</BreadcrumbPage>
                    </BreadcrumbItem>
                  </>
                )}
              </BreadcrumbList>
            </Breadcrumb>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
            <Preferences />
            <Button variant="link" nativeButton={false} render={<a href="/docs/" />}>
              {t("Documentation")}
              <ExternalLink />
            </Button>
          </div>
        </header>
        <div className="w-full max-w-7xl space-y-7 p-6 lg:p-10">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="text-3xl font-semibold tracking-tight">
                {monitorId ? (selected?.name ?? t("Monitor")) : t(tab)}
              </h1>
            </div>
            {createLabel && (
              <Button
                size="lg"
                onClick={() =>
                  setModal(
                    tab === "Monitors"
                      ? "monitor"
                      : tab === "Notifications"
                        ? "channel"
                        : tab === "Status pages"
                          ? "page"
                          : "maintenance",
                  )
                }
              >
                <Plus />
                {t(createLabel)}
              </Button>
            )}
          </div>
          <ErrorNote error={mutation.error ?? editChannel.error ?? monitors.error} />
          {tab === "Monitors" && (
            <>
              <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
                {[
                  { label: t("Total monitors"), value: items.length, icon: Globe },
                  { label: t("Operational"), value: up, icon: Check },
                  { label: t("Down"), value: down, icon: X },
                  { label: t("Pending / paused"), value: items.length - up - down, icon: Clock },
                ].map((stat) => (
                  <Card key={stat.label} className="py-0">
                    <CardContent className="p-5">
                      <div className="flex items-center justify-between text-sm text-muted-foreground">
                        {t(stat.label)}
                        <stat.icon className="size-4" />
                      </div>
                      <p className="mt-3 text-3xl font-semibold">
                        {stat.value.toString().padStart(2, "0")}
                      </p>
                    </CardContent>
                  </Card>
                ))}
              </div>
              {monitorId && detail.isPending ? (
                <p aria-live="polite">{t("Loading monitor…")}</p>
              ) : monitorId && detail.error ? (
                <div className="space-y-4">
                  <ErrorNote error={detail.error} />
                  <Link to="/monitors" className="underline">
                    {t("Back to monitors")}
                  </Link>
                </div>
              ) : selected ? (
                <MonitorDetail
                  monitor={selected}
                  onClose={() => void navigate({ to: "/monitors" })}
                  onEdit={async () => {
                    const detail = await api<MonitorView & { config: MonitorInput }>(
                      "/api/v1/monitors/" + selected.id,
                    );
                    setEditing(detail);
                    setModal("monitor");
                  }}
                />
              ) : (
                <Card className="py-0">
                  <CardContent className="p-0">
                    <div className="flex items-center justify-between gap-4 border-b p-5">
                      <h2 className="font-medium">
                        {t("Your monitors")}{" "}
                        <Badge variant="secondary" className="ml-2">
                          {items.length}
                        </Badge>
                      </h2>
                      <div className="relative max-w-60">
                        <Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" />
                        <Input
                          aria-label={t("Search monitors")}
                          className="pl-9"
                          placeholder={t("Search monitors…")}
                          value={search}
                          disabled={bulk.isPending}
                          onChange={(e) => {
                            setSearch(e.target.value);
                            setSelectedIds([]);
                          }}
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 border-b p-5">
                      {groups.size > 0 && (
                        <Select
                          items={groupOptions}
                          value={currentGroup}
                          disabled={bulk.isPending}
                          onValueChange={(value) => {
                            setGroupFilter(value ?? "all");
                            setSelectedIds([]);
                          }}
                        >
                          <SelectTrigger aria-label={t("Filter by group")}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {groupOptions.map((o) => (
                              <SelectItem key={o.value} value={o.value}>
                                {o.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                      {groups.size > 0 && monitors.data?.truncated && (
                        <p className="text-sm">
                          {t("Group health unavailable: only the first 100 monitors are shown.")}
                        </p>
                      )}
                      <Select
                        value={tagFilter}
                        items={[
                          { value: "all", label: t("All tags") },
                          ...Array.from(new Set(items.flatMap((m) => m.tags)))
                            .sort()
                            .map((tag) => ({ value: "tag:" + tag, label: tag })),
                        ]}
                        onValueChange={(value) => {
                          setTagFilter(value ?? "all");
                          setSelectedIds([]);
                        }}
                        disabled={bulk.isPending}
                      >
                        <SelectTrigger aria-label={t("Filter by tag")}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">{t("All tags")}</SelectItem>
                          {Array.from(new Set(items.flatMap((m) => m.tags)))
                            .sort()
                            .map((tag) => (
                              <SelectItem key={tag} value={"tag:" + tag}>
                                {tag}
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                      <Select
                        value={statusFilter}
                        items={(
                          [
                            "all",
                            "up",
                            "down",
                            "pending",
                            "maintenance",
                            "stale",
                            "paused",
                          ] as const
                        ).map((s) => ({
                          value: s,
                          label:
                            s === "all" ? t("All statuses") : t(s[0]!.toUpperCase() + s.slice(1)),
                        }))}
                        onValueChange={(value) => {
                          setStatusFilter((value ?? "all") as typeof statusFilter);
                          setSelectedIds([]);
                        }}
                        disabled={bulk.isPending}
                      >
                        <SelectTrigger aria-label={t("Filter by status")}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {(
                            [
                              "all",
                              "up",
                              "down",
                              "pending",
                              "maintenance",
                              "stale",
                              "paused",
                            ] as const
                          ).map((s) => (
                            <SelectItem key={s} value={s}>
                              {s === "all"
                                ? t("All statuses")
                                : t(s[0]!.toUpperCase() + s.slice(1))}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Checkbox
                        aria-label={t("Select visible monitors")}
                        checked={visible.length > 0 && activeIds.length === visible.length}
                        disabled={bulk.isPending || !visible.length || Boolean(monitors.error)}
                        onCheckedChange={(checked) =>
                          setSelectedIds(checked ? visible.map((m) => m.id) : [])
                        }
                      />
                      <span role="status">
                        {activeIds.length}
                        {t(" selected · ")}
                        {visible.length}
                        {t(" shown")}
                      </span>
                      <Button
                        variant="outline"
                        disabled={!activeIds.length || bulk.isPending || Boolean(monitors.error)}
                        onClick={() => {
                          bulk.mutate({ paused: true, monitorIds: activeIds });
                        }}
                      >
                        {t("Pause selected")}
                      </Button>
                      <Button
                        variant="outline"
                        disabled={!activeIds.length || bulk.isPending || Boolean(monitors.error)}
                        onClick={() => {
                          bulk.mutate({ paused: false, monitorIds: activeIds });
                        }}
                      >
                        {t("Resume selected")}
                      </Button>
                      {activeIds.length > 0 && (
                        <form
                          className="flex flex-wrap items-center gap-2"
                          onSubmit={(event) => {
                            event.preventDefault();
                            if (groupName.trim() && !bulk.isPending && !monitors.error)
                              bulk.mutate({ groupName, monitorIds: activeIds });
                          }}
                        >
                          <Input
                            className="w-48"
                            list="monitor-groups"
                            aria-label={t("Group name")}
                            placeholder={t("Group name")}
                            maxLength={60}
                            value={groupName}
                            disabled={bulk.isPending}
                            onChange={(e) => setGroupName(e.target.value)}
                          />
                          <datalist id="monitor-groups">
                            {Array.from(groups.keys(), (name) => (
                              <option key={name} value={name} />
                            ))}
                          </datalist>
                          <Button
                            type="submit"
                            variant="outline"
                            disabled={
                              !groupName.trim() || bulk.isPending || Boolean(monitors.error)
                            }
                          >
                            {t("Move to group")}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            disabled={
                              bulk.isPending ||
                              Boolean(monitors.error) ||
                              !visible.some((m) => m.groupName && activeIds.includes(m.id))
                            }
                            onClick={() => bulk.mutate({ groupName: null, monitorIds: activeIds })}
                          >
                            {t("Remove from group")}
                          </Button>
                        </form>
                      )}
                      <ErrorNote error={bulk.error} />
                    </div>
                    {!items.length ? (
                      <div className="p-6">
                        <Empty
                          title={t("No monitors")}
                          description={t("Add an HTTP, TCP, DNS, TLS, or push monitor.")}
                        />
                      </div>
                    ) : (
                      <div className="divide-y">
                        {!visible.length && (
                          <p className="p-5">{t("No monitors match these filters.")}</p>
                        )}
                        {visible.map((m) => (
                          <div
                            key={m.id}
                            className="flex flex-wrap items-center gap-4 px-5 py-5 hover:bg-muted/40"
                          >
                            <Checkbox
                              aria-label={t("Select monitor: {name}", { name: m.name })}
                              checked={activeIds.includes(m.id)}
                              disabled={bulk.isPending || Boolean(monitors.error)}
                              onCheckedChange={(checked) =>
                                setSelectedIds(
                                  checked
                                    ? [...activeIds, m.id]
                                    : activeIds.filter((id) => id !== m.id),
                                )
                              }
                            />
                            <Link
                              className="flex min-w-40 flex-1 items-center gap-3 text-left"
                              to="/monitors/$monitorId"
                              params={{ monitorId: m.id }}
                            >
                              <span className="grid size-10 place-items-center rounded-lg border bg-background">
                                <Globe className="size-4 text-primary" />
                              </span>
                              <span>
                                <span className="block text-sm font-medium">{m.name}</span>
                                <span className="mt-1 block text-xs text-muted-foreground">
                                  {m.groupName && (
                                    <span className="break-all">{m.groupName} · </span>
                                  )}
                                  {m.type.toUpperCase()}
                                  {t(" · every ")}
                                  {m.interval}
                                  {t("s")}
                                </span>
                                {m.type === "tls" && m.message && (
                                  <span className="mt-1 block max-w-72 break-words text-xs text-muted-foreground">
                                    {t(m.message)}
                                  </span>
                                )}
                              </span>
                            </Link>
                            <div className="w-24">
                              <State monitor={m} />
                            </div>
                            <div className="hidden w-24 shrink-0 whitespace-nowrap text-right text-sm tabular-nums sm:block">
                              {formatLatency(m.latency, language)}
                              <span className="ml-1 text-xs text-muted-foreground">{t("ms")}</span>
                            </div>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                mutation.mutate({
                                  path: "/api/v1/monitors/" + m.id + "/pause",
                                  data: { paused: !m.paused },
                                })
                              }
                            >
                              {m.paused ? t("Resume") : t("Pause")}
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={t("View {name}", { name: m.name })}
                              nativeButton={false}
                              render={
                                <Link to="/monitors/$monitorId" params={{ monitorId: m.id }} />
                              }
                            >
                              <ChevronRight />
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              )}
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="size-1.5 rounded-full bg-primary" />
                {t(
                  "Automatic refresh every 30 seconds · Missing observations are not counted as downtime.",
                )}
              </p>
            </>
          )}
          {tab === "Notifications" && (
            <NotificationList
              channels={channels.data?.items ?? []}
              mutate={mutation.mutate}
              onEdit={editChannel.mutate}
              editing={editChannel.isPending}
              testing={mutation.isPending}
            />
          )}
          {tab === "Status pages" && <PageList monitors={items} mutate={mutation.mutate} />}
          {tab === "Maintenance" && <MaintenanceList monitors={items} />}
          {tab === "Incidents" && <IncidentList monitors={items} />}
          {tab === "Agents" && <AgentsPanel />}
          {tab === "Settings" && <SettingsPanel enabled={session.data.user.twoFactorEnabled} />}
        </div>
      </SidebarInset>
      <Dialog
        open={modal !== null}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent
          closeLabel={t("Close")}
          className="max-h-[90vh] overflow-auto bg-card sm:max-w-xl"
        >
          <DialogHeader>
            <DialogTitle>
              {modal === "monitor"
                ? editing
                  ? t("Edit monitor")
                  : t("Add a monitor")
                : modal === "channel"
                  ? editingChannel
                    ? t("Edit notification channel")
                    : t("Add notification channel")
                  : modal === "page"
                    ? t("Create status page")
                    : t("Schedule maintenance")}
            </DialogTitle>
            <DialogDescription>
              {t("Configuration belongs to this installation. Secrets are encrypted at rest.")}
            </DialogDescription>
          </DialogHeader>
          {modal === "monitor" && (
            <MonitorForm existing={editing} channels={channels.data?.items ?? []} onDone={close} />
          )}{" "}
          {modal === "channel" && <ChannelForm existing={editingChannel} onDone={close} />}{" "}
          {modal === "page" && <PageForm monitors={items} onDone={close} />}{" "}
          {modal === "maintenance" && <MaintenanceForm monitors={items} onDone={close} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

type JsonAssertionDraft = {
  pointer: string;
  operator: JsonAssertion["operator"];
  expected: string;
};
function MonitorForm({
  existing,
  channels,
  onDone,
}: {
  existing: (MonitorView & { config: MonitorInput }) | null;
  channels: Channel[];
  onDone: () => void;
}) {
  const { t } = useI18n();

  const [type, setType] = useState(existing?.type ?? "http"),
    [executor, setExecutor] = useState(existing?.agentId ?? "application"),
    [wsMode, setWsMode] = useState<MonitorInput["wsMode"]>(existing?.config.wsMode ?? "handshake"),
    [wsSendEnabled, setWsSendEnabled] = useState(existing?.config.wsSend !== undefined),
    [dnsRecord, setDnsRecord] = useState<MonitorInput["dnsRecord"]>(
      existing?.config.dnsRecord ?? "A",
    ),
    [jsonAssertions, setJsonAssertions] = useState<JsonAssertionDraft[]>(() =>
      (existing?.config.jsonAssertions?.length
        ? existing.config.jsonAssertions
        : [{ pointer: "/status", operator: "equals", value: "ok" } as JsonAssertion]
      ).map((a) => ({
        pointer: a.pointer,
        operator: a.operator,
        expected: "value" in a ? JSON.stringify(a.value) : '"ok"',
      })),
    ),
    [token, setToken] = useState<string | null>(null),
    client = useQueryClient();
  const settings = useQuery({
    queryKey: ["settings"],
    queryFn: () =>
      api<{ applicationProtocols: string[]; nativeWorker?: boolean }>("/api/v1/settings"),
  });
  const agents = useQuery({
    queryKey: ["agents"],
    queryFn: ({ signal }) => api<{ items: AgentView[] }>("/api/v1/agents", { signal }),
  });
  const availableAgents = (agents.data?.items ?? []).filter(
    (a) => a.enrolledAt !== null && a.revokedAt === null && a.capabilities.includes(type),
  );
  const workerWs =
    type === "websocket" && executor === "application" && settings.data?.nativeWorker;
  const doh = type === "dns" && executor === "application" && settings.data?.nativeWorker;
  const localAllowed =
    !(type === "websocket" && settings.data?.nativeWorker && wsMode === "message") &&
    type !== "icmp" &&
    (settings.data?.applicationProtocols ?? ["http"]).includes(type);
  const executorValid =
    type === "push" ||
    (executor === "application" ? localAllowed : availableAgents.some((a) => a.id === executor));
  const executorItems = [
    ...(localAllowed
      ? [
          {
            value: "application",
            label:
              t("Application") +
              (type === "dns" && settings.data?.nativeWorker
                ? " (Cloudflare DoH)"
                : ["tcp", "websocket"].includes(type) && settings.data?.nativeWorker
                  ? " (Cloudflare)"
                  : ["tcp", "dns", "tls", "websocket"].includes(type)
                    ? " (Node/Docker)"
                    : ""),
          },
        ]
      : []),
    ...availableAgents.map((a) => ({ value: a.id, label: `${a.name} (${t(a.status)})` })),
  ];
  // Monitor drafts can contain private request text, HTTP secrets and push tokens.
  // Keep both request variables and one-time responses out of mutation caches.
  const [saving, setSaving] = useState(false),
    [saveError, setSaveError] = useState<Error | null>(null);
  const pendingSave = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pendingSave.current?.abort();
      pendingSave.current = null;
    },
    [],
  );
  const save = {
    isPending: saving,
    error: saveError,
    mutate: async (form: FormData) => {
      if (pendingSave.current) return;
      const controller = new AbortController();
      pendingSave.current = controller;
      const timer = setTimeout(() => controller.abort(), 10000);
      setSaving(true);
      setSaveError(null);
      try {
        const input = {
          name: form.get("name"),
          type,
          url: ["http", "http-json", "websocket"].includes(type) ? form.get("url") : undefined,
          ...(type === "websocket"
            ? {
                wsMode,
                wsSend:
                  wsMode === "message" && wsSendEnabled
                    ? String(form.get("wsSend") ?? "")
                    : undefined,
                wsExpected: wsMode === "message" ? String(form.get("wsExpected") ?? "") : "",
                wsMatch: wsMode === "message" ? (form.get("wsMatch") ?? "equals") : "equals",
              }
            : {}),
          jsonAssertions:
            type === "http-json"
              ? jsonAssertions.map((a, index) => {
                  if (a.operator === "exists" || a.operator === "notExists")
                    return { pointer: a.pointer, operator: a.operator };
                  let value: unknown;
                  try {
                    value = JSON.parse(a.expected);
                  } catch {
                    throw fieldError(
                      ["jsonAssertions", index, "value"],
                      "Expected JSON values must be a quoted string, finite number, boolean or null",
                    );
                  }
                  if (
                    (value !== null && !["string", "number", "boolean"].includes(typeof value)) ||
                    (typeof value === "number" && !Number.isFinite(value))
                  )
                    throw fieldError(
                      ["jsonAssertions", index, "value"],
                      "Expected JSON values must be a quoted string, finite number, boolean or null",
                    );
                  return { pointer: a.pointer, operator: a.operator, value };
                })
              : [],
          host: ["tcp", "tls", "icmp"].includes(type) ? form.get("host") : undefined,
          port: ["tcp", "tls"].includes(type) ? Number(form.get("port")) : undefined,
          ...(type === "tls"
            ? {
                tlsWarnDays: Number(form.get("tlsWarnDays")),
                tlsFailDays: Number(form.get("tlsFailDays")),
              }
            : {}),
          agentId: type === "push" || executor === "application" ? null : executor,
          ...(type === "dns"
            ? {
                dnsName: form.get("dnsName"),
                dnsRecord,
                resolver: form.get("resolver"),
                expectedAnswers: String(form.get("expectedAnswers") ?? "")
                  .split(/\r?\n/)
                  .filter((v) => v.length > 0),
                dnsMatch: form.get("dnsMatch") ?? "contains",
              }
            : {}),
          method: form.get("method") ?? "GET",
          keyword: form.get("keyword") ?? "",
          interval: Number(form.get("interval")),
          failureThreshold: Number(form.get("failureThreshold")),
          recoveryThreshold: Number(form.get("recoveryThreshold")),
          retryInterval: form.get("retryInterval") ? Number(form.get("retryInterval")) : undefined,
          timeout: Number(form.get("timeout") ?? 5),
          tags: String(form.get("tags") ?? "")
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean),
          channelIds: form.getAll("channels"),
          headers: parseHeaders(String(form.get("headers") || "{}")),
          body: form.get("body") ?? "",
          invert: form.get("invert") === "on",
          statusMin: Number(form.get("statusMin") ?? 200),
          statusMax: Number(form.get("statusMax") ?? 299),
        };
        const data = await api<{ pushToken?: string }>(
          existing ? "/api/v1/monitors/" + existing.id : "/api/v1/monitors",
          {
            method: existing ? "PUT" : "POST",
            headers: { "idempotency-key": crypto.randomUUID() },
            body: JSON.stringify(input),
            signal: controller.signal,
          },
        );
        if (pendingSave.current !== controller) return;
        client.invalidateQueries({ queryKey: ["monitors"] });
        if (data.pushToken) setToken(data.pushToken);
        else onDone();
      } catch (error) {
        if (pendingSave.current === controller)
          setSaveError(
            controller.signal.aborted
              ? new Error(
                  "Saving timed out and may have completed. Refresh monitors before trying again.",
                )
              : error instanceof Error
                ? error
                : new Error("Unable to save monitor."),
          );
      } finally {
        clearTimeout(timer);
        if (pendingSave.current === controller) {
          pendingSave.current = null;
          setSaving(false);
        }
      }
    },
  };
  if (token)
    return (
      <div className="space-y-4">
        <p>{t("Save this heartbeat token now. It will not be shown again.")}</p>
        <code className="block break-all rounded-lg bg-muted p-4 text-xs">
          {location.origin}/api/push/{token}
        </code>
        <Button onClick={onDone}>{t("Saved, close")}</Button>
      </div>
    );
  const config = existing?.config;
  return (
    <ValidatedForm
      error={save.error}
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(new FormData(e.currentTarget));
      }}
    >
      <Field label={t("Name")} name="name" defaultValue={existing?.name} required />
      <Field label={t("Monitor type")} name="type">
        <Select
          value={type}
          disabled={!!existing}
          onValueChange={(value) => {
            if (value) setType(value as MonitorView["type"]);
          }}
          items={[
            { value: "http", label: t("HTTP / HTTPS") },
            { value: "http-json", label: t("HTTP JSON") },
            { value: "push", label: t("Push heartbeat") },
            { value: "tcp", label: t("TCP connection") },
            { value: "dns", label: t("DNS record") },
            { value: "tls", label: t("TLS certificate") },
            { value: "icmp", label: t("ICMP ping (agent)") },
            { value: "websocket", label: t("WebSocket") },
          ]}
        >
          <SelectTrigger id="type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="http">{t("HTTP / HTTPS")}</SelectItem>
            <SelectItem value="http-json">{t("HTTP JSON")}</SelectItem>
            <SelectItem value="push">{t("Push heartbeat")}</SelectItem>
            <SelectItem value="tcp">{t("TCP connection")}</SelectItem>
            <SelectItem value="dns">{t("DNS record")}</SelectItem>
            <SelectItem value="tls">{t("TLS certificate")}</SelectItem>
            <SelectItem value="icmp">{t("ICMP ping (agent)")}</SelectItem>
            <SelectItem value="websocket">{t("WebSocket")}</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      {type !== "push" && (
        <>
          <Field label={t("Executor")} name="executor">
            <Select
              value={executorValid ? executor : null}
              onValueChange={(value) => {
                if (value) setExecutor(value);
              }}
              items={executorItems}
            >
              <SelectTrigger id="executor">
                <SelectValue placeholder={t("Select an executor")} />
              </SelectTrigger>
              <SelectContent>
                {executorItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <ErrorNote error={settings.error || agents.error} />
          {!executorValid && (
            <p className="text-sm text-muted-foreground">
              {t("Select an enrolled agent supporting ")}
              {type.toUpperCase()}
              {t(". See the agent setup documentation.")}
            </p>
          )}
        </>
      )}
      {type === "websocket" && (
        <>
          <Field
            label={t("WebSocket URL")}
            name="url"
            placeholder="wss://service.example.com/health"
            defaultValue={config?.url}
            required
            hint={t(
              "Use ws:// or wss:// with a public destination and port 1–65535. No URL credentials, fragments or redirects. WSS validates the original hostname and certificate chain.",
            )}
          />
          <Field label={t("WebSocket check")} name="wsMode">
            <Select
              name="wsMode"
              value={wsMode}
              onValueChange={(value) => {
                if (value) setWsMode(value as MonitorInput["wsMode"]);
              }}
              items={[
                { value: "handshake", label: t("Handshake only") },
                { value: "message", label: t("First text message") },
              ]}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="handshake">{t("Handshake only")}</SelectItem>
                <SelectItem value="message">{t("First text message")}</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {wsMode === "message" && (
            <>
              <Field label={t("Send a text message")} name="wsSendEnabled">
                <Checkbox
                  checked={wsSendEnabled}
                  onCheckedChange={(value) => setWsSendEnabled(Boolean(value))}
                />
              </Field>
              {wsSendEnabled && (
                <Field
                  label={t("Text to send")}
                  name="wsSend"
                  hint={t(
                    "One UTF-8 text message, at most 4,096 bytes. Empty text sends an empty message; disable sending to wait for a server greeting.",
                  )}
                >
                  <Textarea name="wsSend" defaultValue={config?.wsSend ?? ""} />
                </Field>
              )}
              <Field label={t("Text matching")} name="wsMatch">
                <Select
                  name="wsMatch"
                  defaultValue={config?.wsMatch ?? "equals"}
                  items={[
                    { value: "equals", label: t("Equals") },
                    { value: "contains", label: t("Contains") },
                  ]}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="equals">{t("Equals")}</SelectItem>
                    <SelectItem value="contains">{t("Contains")}</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <Field
                label={t("Expected text")}
                name="wsExpected"
                hint={t(
                  "The first application message must be UTF-8 text and match exactly or contain this literal text. Case/whitespace matter. Expected text is at most 4,096 bytes; empty is allowed for Equals only.",
                )}
              >
                <Textarea name="wsExpected" defaultValue={config?.wsExpected ?? ""} />
              </Field>
            </>
          )}
          {workerWs ? (
            <p className="text-sm text-muted-foreground">
              {t(
                "Cloudflare checks handshakes only on default ports. Choose an agent for messages or custom ports.",
              )}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t(
                "Node/Docker or a compatible enrolled agent only. Maximum received message 64 KiB, 32 fragments, 64 buffered chunks, 16 control frames and 96 KiB total response bytes; compression is disabled. No HTTP headers, custom subprotocols, authentication bypass or automatic fallback. The shared timeout bounds DNS, handshake and message waiting.",
              )}
            </p>
          )}
        </>
      )}
      {type === "dns" && (
        <>
          <Field
            label={t("DNS name")}
            name="dnsName"
            hint={t(
              "Enter a DNS name such as service.example.com, without a URL, IP address or port.",
            )}
            placeholder="service.example.com"
            defaultValue={config?.dnsName}
            required
          />
          <Field label={t("Record type")} name="dnsRecord">
            <Select
              name="dnsRecord"
              value={dnsRecord}
              onValueChange={(value) => {
                if (value) setDnsRecord(value as MonitorInput["dnsRecord"]);
              }}
              items={["A", "AAAA", "CNAME", "MX", "TXT", "NS"].map((value) => ({
                value,
                label: value,
              }))}
            >
              <SelectTrigger id="dnsRecord">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {["A", "AAAA", "CNAME", "MX", "TXT", "NS"].map((record) => (
                  <SelectItem key={record} value={record}>
                    {record}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {doh ? (
            <>
              <input type="hidden" name="resolver" value="cloudflare-doh" />
              <p className="text-sm text-muted-foreground">
                {t(
                  "Queries go to Cloudflare DNS over HTTPS. To use a resolver IP, select a DNS agent.",
                )}
              </p>
            </>
          ) : (
            <Field
              label={t("Resolver IP")}
              name="resolver"
              hint={t(
                "Enter a public literal IP address, e.g. 1.1.1.1 or 2606:4700:4700::1111. Port 53 is used; do not enter a URL.",
              )}
              placeholder="1.1.1.1"
              defaultValue={
                config?.resolver === "cloudflare-doh" ? "" : (config?.resolver ?? "1.1.1.1")
              }
              required
            />
          )}
          <Field label={t("Expected answers (one per line, optional)")} name="expectedAnswers">
            <Textarea
              id="expectedAnswers"
              name="expectedAnswers"
              defaultValue={config?.expectedAnswers?.join("\n")}
            />
          </Field>
          <Field label={t("Answer matching")} name="dnsMatch">
            <Select
              name="dnsMatch"
              defaultValue={config?.dnsMatch ?? "contains"}
              items={[
                { value: "contains", label: t("Contains expected answers") },
                { value: "exact", label: t("Exact answer set") },
              ]}
            >
              <SelectTrigger id="dnsMatch">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="contains">{t("Contains expected answers")}</SelectItem>
                <SelectItem value="exact">{t("Exact answer set")}</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {!doh && (
            <p className="text-sm text-muted-foreground">
              {t(
                "Use a public resolver IP (port 53), not a URL. Empty expectations require at least one record. MX format: priority hostname. TXT is case/whitespace-sensitive; chunks are joined. Resolver failures produce stale coverage, not target DOWN.",
              )}
            </p>
          )}
        </>
      )}
      {["tcp", "tls", "icmp"].includes(type) && (
        <>
          <Field
            label={t("Host")}
            name="host"
            hint={
              type === "icmp"
                ? t("Enter only a hostname or IP address, not a URL. ICMP uses no port.")
                : t(
                    "Enter only a hostname or IP address, e.g. good.badssl.com. Use the separate Port field; do not enter https://, a path or credentials.",
                  )
            }
            placeholder="service.example.com"
            defaultValue={config?.host}
            required
          />
          {type === "tcp" && executor === "application" && settings.data?.nativeWorker && (
            <p className="text-sm text-muted-foreground">
              {t(
                "Cloudflare blocks TCP to its own IP ranges and port 25. Choose an agent for these targets.",
              )}
            </p>
          )}
          {type !== "icmp" && (
            <Field
              label={t("Port")}
              name="port"
              type="number"
              min={1}
              max={65535}
              defaultValue={config?.port ?? 443}
              required
            />
          )}
          {type === "icmp" ? (
            <p className="text-sm text-muted-foreground">
              {t(
                "One ICMP echo request through an explicitly opted-in Linux agent with iputils ping. Public destinations only. No application/Worker fallback or automatic privilege grants. Missing permissions and local execution failures produce stale coverage, not target DOWN.",
              )}
            </p>
          ) : type === "tls" ? (
            <>
              <Field
                label={t("Expiry warning (days)")}
                name="tlsWarnDays"
                hint={t(
                  "Use a whole number from 0 to 3,650, at least as large as the failure threshold.",
                )}
                type="number"
                min={0}
                max={3650}
                defaultValue={config?.tlsWarnDays ?? 30}
                required
              />
              <Field
                label={t("Expiry failure (days)")}
                name="tlsFailDays"
                type="number"
                min={0}
                max={3650}
                defaultValue={config?.tlsFailDays ?? 7}
                required
              />
              <p className="text-sm text-muted-foreground">
                {t(
                  "Validates hostname and certificate chain with TLS 1.2 or newer. Warnings are advisory; reaching the failure threshold triggers normal DOWN handling. Warning days must be at least failure days. Public destinations only; no application payload or STARTTLS.",
                )}
              </p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t(
                "Checks connection establishment only; no TLS handshake or application data. Public destinations only; private/reserved addresses are rejected.",
              )}
            </p>
          )}
        </>
      )}
      {["http", "http-json"].includes(type) && (
        <>
          <Field
            label={t("URL")}
            name="url"
            hint={t(
              "Enter a complete http:// or https:// URL, including any path, e.g. https://example.com/health.",
            )}
            type="url"
            placeholder="https://example.com/health"
            defaultValue={config?.url}
            required
          />
          <Field
            label={t("Expected keyword (optional)")}
            name="keyword"
            defaultValue={config?.keyword}
          />
          {type === "http-json" && (
            <div className="space-y-4 rounded-lg border p-4">
              <Field label={t("JSON assertions (all must pass)")} name="jsonAssertions" group>
                <p className="text-sm text-muted-foreground">
                  {t(
                    'Use JSON Pointer paths, such as /status or /items/0/healthy; an empty path selects the root. Escape / as ~1 and ~ as ~0. Values are typed JSON scalars: "ok", true, 42 or null. Limits: 64 KiB, depth 32, 4,096 values. Incompatible agents are excluded; no fallback is used.',
                  )}
                </p>
                {jsonAssertions.map((assertion, index) => {
                  const update = (patch: Partial<JsonAssertionDraft>) =>
                    setJsonAssertions((rows) =>
                      rows.map((row, i) => (i === index ? { ...row, ...patch } : row)),
                    );
                  return (
                    <div key={index} className="space-y-3 rounded border p-3">
                      <Field
                        label={t("JSON pointer {count}", { count: index + 1 })}
                        name={`jsonPointer${index}`}
                      >
                        <Input
                          id={`jsonPointer${index}`}
                          value={assertion.pointer}
                          maxLength={512}
                          placeholder={t("/status (empty = root)")}
                          onChange={(event) => update({ pointer: event.target.value })}
                        />
                      </Field>
                      <Field
                        label={t("JSON operator {count}", { count: index + 1 })}
                        name={`jsonOperator${index}`}
                      >
                        <Select
                          value={assertion.operator}
                          onValueChange={(value) => {
                            if (value) update({ operator: value as JsonAssertion["operator"] });
                          }}
                          items={[
                            { value: "equals", label: t("Equals") },
                            { value: "notEquals", label: t("Does not equal") },
                            { value: "exists", label: t("Exists") },
                            { value: "notExists", label: t("Does not exist") },
                          ]}
                        >
                          <SelectTrigger id={`jsonOperator${index}`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="equals">{t("Equals")}</SelectItem>
                            <SelectItem value="notEquals">{t("Does not equal")}</SelectItem>
                            <SelectItem value="exists">{t("Exists")}</SelectItem>
                            <SelectItem value="notExists">{t("Does not exist")}</SelectItem>
                          </SelectContent>
                        </Select>
                      </Field>
                      {["equals", "notEquals"].includes(assertion.operator) && (
                        <Field
                          label={t("Expected JSON value {count}", { count: index + 1 })}
                          name={`jsonExpected${index}`}
                        >
                          <Input
                            id={`jsonExpected${index}`}
                            value={assertion.expected}
                            maxLength={4096}
                            onChange={(event) => update({ expected: event.target.value })}
                            required
                          />
                        </Field>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={jsonAssertions.length <= 1}
                        onClick={() =>
                          setJsonAssertions((rows) => rows.filter((_, i) => i !== index))
                        }
                      >
                        {t("Remove JSON assertion ")}
                        {index + 1}
                      </Button>
                    </div>
                  );
                })}
                <Button
                  type="button"
                  variant="outline"
                  disabled={jsonAssertions.length >= 10}
                  onClick={() =>
                    setJsonAssertions((rows) => [
                      ...rows,
                      { pointer: "", operator: "exists", expected: '"ok"' },
                    ])
                  }
                >
                  {t("Add JSON assertion")}
                </Button>
              </Field>
            </div>
          )}
          <Collapsible data-validation-section="http">
            <CollapsibleTrigger render={<Button variant="outline" />}>
              {t("Advanced HTTP settings")}
            </CollapsibleTrigger>
            <CollapsibleContent keepMounted className="space-y-4 pt-4">
              <Field label={t("Method")} name="method">
                <Select
                  name="method"
                  defaultValue={config?.method ?? "GET"}
                  items={["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].map((value) => ({
                    value,
                    label: value,
                  }))}
                >
                  <SelectTrigger id="method">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].map((method) => (
                      <SelectItem key={method} value={method}>
                        {method}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <div className="grid grid-cols-2 gap-4">
                <Field
                  label={t("Minimum status")}
                  name="statusMin"
                  type="number"
                  defaultValue={config?.statusMin ?? 200}
                  min={100}
                  max={599}
                />
                <Field
                  label={t("Maximum status")}
                  name="statusMax"
                  type="number"
                  defaultValue={config?.statusMax ?? 299}
                  min={100}
                  max={599}
                />
              </div>
              <Field
                label={t("Headers (JSON)")}
                name="headers"
                hint={t(
                  'Use a JSON object with text values, e.g. {"Accept":"application/json"}. Values are not included in validation messages.',
                )}
              >
                <Textarea
                  id="headers"
                  name="headers"
                  defaultValue={JSON.stringify(config?.headers ?? {})}
                />
              </Field>
              <Field label={t("Request body")} name="body">
                <Textarea id="body" name="body" defaultValue={config?.body} />
              </Field>
              {type === "http" && (
                <div className="flex items-center gap-2">
                  <Checkbox id="invert" name="invert" defaultChecked={config?.invert} />
                  <Label htmlFor="invert">{t("Invert assertion")}</Label>
                </div>
              )}
            </CollapsibleContent>
          </Collapsible>
        </>
      )}
      <div className="grid grid-cols-2 gap-4">
        <Field
          label={t("Interval (seconds)")}
          name="interval"
          type="number"
          min={60}
          max={86400}
          defaultValue={config?.interval ?? 60}
          required
        />
        <Field
          label={t("Timeout (seconds)")}
          name="timeout"
          type="number"
          min={1}
          max={10}
          defaultValue={config?.timeout ?? 5}
        />
        <Field
          label={t("Failures before DOWN")}
          name="failureThreshold"
          type="number"
          min={1}
          max={10}
          required
          defaultValue={config?.failureThreshold ?? 2}
        />
        <Field
          label={t("Successes before recovery")}
          name="recoveryThreshold"
          type="number"
          min={1}
          max={10}
          required
          defaultValue={config?.recoveryThreshold ?? 1}
        />
      </div>
      <Field
        label={t("Retry interval (seconds)")}
        name="retryInterval"
        type="number"
        min={60}
        max={86400}
        defaultValue={config?.retryInterval}
      />
      <p className="text-sm text-muted-foreground">
        {t("Only while confirming a failure. Leave blank for the normal interval.")}
      </p>
      <Field
        label={t("Tags (comma-separated)")}
        name="tags"
        defaultValue={config?.tags.join(", ")}
      />
      {channels.length > 0 && (
        <Field label={t("Notification channels")} name="channelIds" group>
          {channels.map((c) => (
            <div key={c.id} className="mr-4 inline-flex items-center gap-2">
              <Checkbox
                id={"channel-" + c.id}
                name="channels"
                value={c.id}
                defaultChecked={config?.channelIds.includes(c.id)}
              />
              <Label htmlFor={"channel-" + c.id}>{c.name}</Label>
            </div>
          ))}
        </Field>
      )}
      <ErrorNote error={save.error} />
      <Button type="submit" disabled={save.isPending || !executorValid}>
        {save.isPending ? t("Saving…") : t("Save monitor")}
      </Button>
    </ValidatedForm>
  );
}

function MonitorDetail({
  monitor,
  onClose,
  onEdit,
}: {
  monitor: MonitorView;
  onClose: () => void;
  onEdit: () => Promise<void>;
}) {
  const { t, language } = useI18n();

  const data = useQuery({
      queryKey: ["history", monitor.id],
      queryFn: () => api<History>("/api/v1/monitors/" + monitor.id + "/history"),
    }),
    client = useQueryClient();
  const action = useMutation({
    mutationFn: async (type: "delete" | "rotate" | "test") => {
      type Result = {
        pushToken?: string;
        message?: string;
        latency?: number | null;
        jobId?: string;
      };
      const path =
        "/api/v1/monitors/" +
        monitor.id +
        (type === "rotate" ? "/rotate-token" : type === "test" ? "/test" : "");
      let result = await api<Result>(path, { method: type === "delete" ? "DELETE" : "POST" });
      // Only poll the receipt. Retrying POST would run another target check.
      for (let attempt = 0; result.jobId && attempt < 23; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        result = await api<Result>(path + "/" + result.jobId);
      }
      if (result.jobId) throw new Error("Agent test unavailable or expired");
      return result;
    },
    onSuccess: (_data, type) => {
      client.invalidateQueries({ queryKey: ["monitors"] });
      if (type === "delete") onClose();
    },
  });
  return (
    <Card className="py-0">
      <CardContent className="space-y-5 p-6">
        <div className="flex flex-wrap justify-between gap-3">
          <Button variant="outline" onClick={onClose}>
            {t("← All monitors")}
          </Button>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => void onEdit()}>
              {t("Edit")}
            </Button>
            {["http", "http-json", "tcp", "dns", "tls", "websocket", "icmp"].includes(
              monitor.type,
            ) && (
              <Button
                variant="outline"
                disabled={action.isPending}
                onClick={() => action.mutate("test")}
              >
                {t("Test check")}
              </Button>
            )}
            {monitor.type === "push" && (
              <Button variant="outline" onClick={() => action.mutate("rotate")}>
                {t("Rotate token")}
              </Button>
            )}
            <AlertDialog>
              <AlertDialogTrigger render={<Button variant="destructive" />}>
                {t("Delete")}
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t("Delete {name}?", { name: monitor.name })}</AlertDialogTitle>
                  <AlertDialogDescription>
                    {t(
                      "This permanently deletes the monitor and its history. This cannot be undone.",
                    )}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <ErrorNote error={action.error} />
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={action.isPending}>{t("Cancel")}</AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    disabled={action.isPending}
                    onClick={() => action.mutate("delete")}
                  >
                    {t("Delete monitor")}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </div>
        <ErrorNote error={action.error ?? data.error} />
        {action.isPending && action.variables === "test" && (
          <p role="status">{t("Running test check…")}</p>
        )}
        {action.data?.message && (
          <p role="status" className="rounded-lg bg-muted p-3 text-sm">
            {t(action.data.message)} · {formatLatency(action.data.latency, language)}
            {t(" ms (test only; does not change scheduled state)")}
          </p>
        )}
        {action.data?.pushToken && (
          <code className="block break-all rounded bg-muted p-3 text-xs">
            {location.origin}/api/push/{action.data.pushToken}
          </code>
        )}
        <div className="flex gap-8">
          <div>
            <p className="text-sm text-muted-foreground">{t("Recent observed uptime")}</p>
            <p className="mt-2 text-2xl font-semibold">
              {data.data?.uptime == null ? "—" : percent(data.data.uptime, language)}%
            </p>
          </div>
          <div>
            <p className="text-sm text-muted-foreground">{t("Last check")}</p>
            <p className="mt-2 text-sm">{stamp(monitor.lastChecked, language)}</p>
          </div>
        </div>
        {monitor.type === "tls" && (
          <p role="status" className="rounded-lg bg-muted p-3 text-sm">
            {t(monitor.message) || t("Awaiting TLS certificate check")}
          </p>
        )}
        <Separator />
        {data.data?.samples.length ? (
          <div className="h-64 w-full" role="img" aria-label={t("Response latency over time")}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.data.samples.slice(-180)}>
                <CartesianGrid stroke="var(--chart-1)" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  stroke="var(--muted-foreground)"
                  dataKey="at"
                  tickFormatter={(v) => clockTime(Number(v), language)}
                  minTickGap={50}
                />
                <YAxis stroke="var(--muted-foreground)" unit="ms" />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "var(--popover)",
                    color: "var(--popover-foreground)",
                    borderColor: "var(--border)",
                  }}
                  itemStyle={{ color: "var(--popover-foreground)" }}
                  labelFormatter={(v) => stamp(Number(v), language)}
                />
                <Area
                  type="monotone"
                  dataKey="ms"
                  stroke="var(--chart-2)"
                  fill="var(--chart-1)"
                  connectNulls={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <Empty
            title={t("Waiting for observations")}
            description={t("The first scheduled check will appear here shortly.")}
          />
        )}
        <p className="text-sm text-muted-foreground">
          {monitor.type === "push" ? monitor.message : t(monitor.message)}
        </p>
        <Separator />
        <Dependencies key={monitor.id} id={monitor.id} />
      </CardContent>
    </Card>
  );
}

type Mutate = (input: { path: string; data?: unknown; method?: string }) => void;
function NotificationList({
  channels,
  mutate,
  onEdit,
  editing,
  testing,
}: {
  channels: Channel[];
  mutate: Mutate;
  onEdit: (id: string) => void;
  editing: boolean;
  testing: boolean;
}) {
  const { t } = useI18n();

  const deliveries = useQuery({
    queryKey: ["deliveries"],
    queryFn: () =>
      api<{
        items: {
          id: string;
          kind: string;
          status: string;
          attempts: number;
          lastError: string | null;
        }[];
      }>("/api/v1/deliveries"),
  });
  return (
    <div className="space-y-6">
      {!channels.length ? (
        <Empty
          title={t("No notification channels")}
          description={t("Add a webhook, Slack, Discord, Telegram, or ntfy channel.")}
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {channels.map((c) => (
            <Card key={c.id} className="py-0">
              <CardContent className="flex items-center justify-between gap-3 p-5">
                <div>
                  <h2 className="font-medium">{c.name}</h2>
                  <p className="text-sm text-muted-foreground">{c.type}</p>
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    disabled={testing}
                    onClick={() => mutate({ path: "/api/v1/channels/" + c.id + "/test", data: {} })}
                  >
                    {t("Test")}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={editing}
                    aria-label={t("Edit {name}", { name: c.name })}
                    onClick={() => onEdit(c.id)}
                  >
                    {t("Edit")}
                  </Button>
                  <Button
                    variant="ghost"
                    aria-label={t("Delete {name}", { name: c.name })}
                    onClick={() => mutate({ path: "/api/v1/channels/" + c.id, method: "DELETE" })}
                  >
                    <X />
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      <p className="text-sm text-muted-foreground">
        {t(
          "Tests are queued for the next notification dispatch (normally within one minute). Check delivery status below; queued does not mean delivered.",
        )}
      </p>
      <h2 className="font-medium">{t("Recent deliveries")}</h2>
      <ErrorNote error={deliveries.error} />
      <div className="space-y-2">
        {deliveries.data?.items.map((d) => (
          <div
            key={d.id}
            className="flex justify-between gap-4 rounded-lg border bg-card p-4 text-sm"
          >
            <div>
              <p>
                {t(d.kind)} · {d.attempts}
                {t(" attempt(s)")}
              </p>
              {d.lastError && <p className="mt-1 text-destructive">{t(d.lastError)}</p>}
            </div>
            <Badge variant={d.status === "dead" ? "destructive" : "secondary"}>{t(d.status)}</Badge>
          </div>
        ))}
      </div>
    </div>
  );
}
function ChannelForm({ existing, onDone }: { existing: ChannelDetail | null; onDone: () => void }) {
  const { t } = useI18n();

  const [type, setType] = useState(existing?.config.type ?? "webhook"),
    client = useQueryClient();
  const save = useMutation({
    mutationFn: (form: FormData) =>
      api(existing ? "/api/v1/channels/" + existing.id : "/api/v1/channels", {
        method: existing ? "PUT" : "POST",
        body: JSON.stringify(Object.fromEntries([...form.entries()].filter(([, v]) => v !== ""))),
      }),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ["channels"] });
      onDone();
    },
  });
  return (
    <ValidatedForm
      error={save.error}
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(new FormData(e.currentTarget));
      }}
    >
      <Field label={t("Name")} name="name" defaultValue={existing?.config.name} required />
      <Field label={t("Provider")} name="type">
        <Select
          name="type"
          value={type}
          onValueChange={(value) => {
            if (value) setType(value);
          }}
          items={["webhook", "slack", "discord", "telegram", "ntfy"].map((value) => ({
            value,
            label: value,
          }))}
        >
          <SelectTrigger id="type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {["webhook", "slack", "discord", "telegram", "ntfy"].map((provider) => (
              <SelectItem key={provider} value={provider}>
                {provider}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      {type !== "telegram" && (
        <Field
          label={t("Endpoint URL")}
          name="url"
          hint={t(
            "Enter the complete provider http:// or https:// endpoint URL, not a bare hostname.",
          )}
          type="url"
          defaultValue={existing?.config.url}
          required
        />
      )}
      {["telegram", "ntfy"].includes(type) && (
        <Field
          label={t("Token")}
          name="token"
          type="password"
          defaultValue={existing?.config.token}
          required={type === "telegram"}
        />
      )}{" "}
      {type === "telegram" && (
        <Field label={t("Chat ID")} name="chatId" defaultValue={existing?.config.chatId} required />
      )}
      {type === "ntfy" && (
        <>
          <Field label={t("Topic (optional)")} name="topic" defaultValue={existing?.config.topic} />
          <p className="text-sm text-muted-foreground">
            {t(
              "Use the full topic URL and leave Topic empty, or use the server URL with a separate Topic. Do not enter the topic twice.",
            )}
          </p>
        </>
      )}
      {type === "webhook" && (
        <Field
          label={t("Signing secret (optional)")}
          name="secret"
          type="password"
          defaultValue={existing?.config.secret}
        />
      )}
      <ErrorNote error={save.error} />
      <Button type="submit" disabled={save.isPending}>
        {t("Save channel")}
      </Button>
    </ValidatedForm>
  );
}
function MonitorChoices({ monitors }: { monitors: MonitorView[] }) {
  const { t } = useI18n();

  return (
    <Field label={t("Monitors")} name="monitorIds" group>
      <div className="max-h-40 space-y-2 overflow-auto">
        {monitors.map((m) => (
          <div key={m.id} className="flex items-center gap-2">
            <Checkbox id={"monitor-" + m.id} name="monitorIds" value={m.id} />
            <Label htmlFor={"monitor-" + m.id}>{m.name}</Label>
          </div>
        ))}
      </div>
    </Field>
  );
}
function PageForm({ monitors, onDone }: { monitors: MonitorView[]; onDone: () => void }) {
  const { t } = useI18n();

  const client = useQueryClient(),
    save = useMutation({
      mutationFn: (form: FormData) =>
        post("/api/v1/pages", {
          title: form.get("title"),
          slug: form.get("slug"),
          description: form.get("description"),
          published: form.get("published") === "on",
          monitorIds: form.getAll("monitorIds"),
        }),
      onSuccess: () => {
        client.invalidateQueries({ queryKey: ["pages"] });
        onDone();
      },
    });
  return (
    <ValidatedForm
      error={save.error}
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(new FormData(e.currentTarget));
      }}
    >
      <Field label={t("Title")} name="title" required />
      <Field
        label={t("Slug")}
        name="slug"
        placeholder="my-services"
        hint={t("Use lowercase letters, numbers and single hyphens, e.g. my-services.")}
        required
      />
      <Field label={t("Description")} name="description">
        <Textarea id="description" name="description" />
      </Field>
      <MonitorChoices monitors={monitors} />
      <div className="flex items-center gap-2">
        <Checkbox id="published" name="published" />
        <Label htmlFor="published">{t("Publish immediately")}</Label>
      </div>
      <ErrorNote error={save.error} />
      <Button type="submit" disabled={save.isPending}>
        {t("Create page")}
      </Button>
    </ValidatedForm>
  );
}
function PageList({ monitors: _monitors, mutate }: { monitors: MonitorView[]; mutate: Mutate }) {
  const { t } = useI18n();

  const pages = useQuery({
    queryKey: ["pages"],
    queryFn: () => api<{ items: Page[] }>("/api/v1/pages"),
  });
  if (!pages.data?.items.length)
    return (
      <Empty
        title={t("No status pages")}
        description={t("Create a status page and select the monitors to display.")}
      />
    );
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {pages.data.items.map((p) => (
        <Card key={p.id} className="py-0">
          <CardContent className="space-y-4 p-6">
            <div className="flex justify-between">
              <h2 className="font-medium">{p.title}</h2>
              <Badge variant="secondary">{p.published ? t("Published") : t("Draft")}</Badge>
            </div>
            <p className="text-sm text-muted-foreground">{p.description}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={() =>
                  mutate({
                    path: "/api/v1/pages/" + p.id,
                    method: "PUT",
                    data: {
                      slug: p.slug,
                      title: p.title,
                      description: p.description,
                      published: !p.published,
                      monitorIds: p.monitorIds,
                    },
                  })
                }
              >
                {p.published ? t("Unpublish") : t("Publish")}
              </Button>
              <Button
                variant="link"
                nativeButton={false}
                render={<a href={"/status/" + p.slug} target="_blank" rel="noreferrer" />}
              >
                {t("View")}
                <ExternalLink />
              </Button>
              {p.published && (
                <Button
                  variant="link"
                  nativeButton={false}
                  render={
                    <a
                      href={"/api/public/status/" + p.slug + "/badge.svg"}
                      target="_blank"
                      rel="noreferrer"
                    />
                  }
                >
                  {t("Badge")}
                  <ExternalLink />
                </Button>
              )}
              {p.published && (
                <Button
                  variant="link"
                  nativeButton={false}
                  render={
                    <a
                      href={"/api/public/status/" + p.slug + "/metrics"}
                      target="_blank"
                      rel="noreferrer"
                    />
                  }
                >
                  {t("Metrics")}
                  <ExternalLink />
                </Button>
              )}
              <PageIncidentDialog page={p} />
              <Button
                variant="ghost"
                aria-label={t("Delete {name}", { name: p.title })}
                onClick={() => mutate({ path: "/api/v1/pages/" + p.id, method: "DELETE" })}
              >
                <X />
              </Button>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
function PageIncidentDialog({ page }: { page: Page }) {
  const { t } = useI18n();

  const [open, setOpen] = useState(false),
    client = useQueryClient();
  const save = useMutation({
    mutationFn: (form: FormData) =>
      post("/api/v1/pages/" + page.id + "/incident", {
        message: String(form.get("message") ?? "") || null,
      }),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ["pages"] });
      setOpen(false);
    },
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="ghost" />}>{t("Incident update")}</DialogTrigger>
      <DialogContent closeLabel={t("Close")}>
        <DialogHeader>
          <DialogTitle>{t("Update incident")}</DialogTitle>
          <DialogDescription>
            {t("Publish an update to ")}
            {page.title}
            {t(". Leave the message blank to clear it.")}
          </DialogDescription>
        </DialogHeader>
        <ValidatedForm
          error={save.error}
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate(new FormData(event.currentTarget));
          }}
        >
          <Field label={t("Message")} name="message">
            <Textarea
              id="incident-message"
              name="message"
              defaultValue={page.incident ?? ""}
              maxLength={2000}
            />
          </Field>
          <ErrorNote error={save.error} />
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>{t("Cancel")}</DialogClose>
            <Button type="submit" disabled={save.isPending}>
              {t("Publish update")}
            </Button>
          </DialogFooter>
        </ValidatedForm>
      </DialogContent>
    </Dialog>
  );
}
function IncidentList({ monitors }: { monitors: MonitorView[] }) {
  const { t, language } = useI18n();

  const incidents = useQuery({
    queryKey: ["incidents"],
    queryFn: () => api<{ items: Incident[] }>("/api/v1/incidents"),
  });
  return (
    <div className="space-y-3">
      {!incidents.data?.items.length ? (
        <Empty
          title={t("No incidents")}
          description={t("Confirmed outages and recoveries are listed here.")}
        />
      ) : (
        incidents.data.items.map((i) => (
          <Card key={i.id} className="py-0">
            <CardContent className="flex justify-between gap-4 p-5">
              <div>
                <h2 className="font-medium">
                  {monitors.find((m) => m.id === i.monitorId)?.name ?? t("Monitor")}
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {i.message} · {stamp(i.startedAt, language)}
                </p>
              </div>
              <Badge variant={i.resolvedAt ? "secondary" : "destructive"}>
                {i.resolvedAt ? t("Resolved") : t("Ongoing")}
              </Badge>
            </CardContent>
          </Card>
        ))
      )}
    </div>
  );
}
function SettingsPanel({ enabled }: { enabled: boolean }) {
  const { t } = useI18n();

  const settings = useQuery({
    queryKey: ["settings"],
    queryFn: () =>
      api<{ capacity: number; rawDays: number; hourlyDays: number; incidentDays: number }>(
        "/api/v1/settings",
      ),
  });
  return (
    <Card className="py-0">
      <CardContent className="space-y-6 p-6">
        <AccountSecurity enabled={enabled} />
        <Separator />
        <h2 className="font-medium">{t("Limits and retention")}</h2>
        <dl className="grid grid-cols-2 gap-4 text-sm">
          <dt>{t("Monitor capacity")}</dt>
          <dd>{settings.data?.capacity ?? "—"}</dd>
          <dt>{t("Detailed observations")}</dt>
          <dd>
            {settings.data?.rawDays}
            {t(" days")}
          </dd>
          <dt>{t("Hourly history")}</dt>
          <dd>
            {settings.data?.hourlyDays}
            {t(" days")}
          </dd>
          <dt>{t("Incident history")}</dt>
          <dd>
            {settings.data?.incidentDays}
            {t(" days")}
          </dd>
        </dl>
        <Separator />
        <p className="text-sm text-muted-foreground">
          {t(
            "Back up your database and encryption key together. Rotate administrator credentials using the operator bootstrap command with --reset. Cloudflare free-tier capacity remains subject to deployment CPU and quota verification.",
          )}
        </p>
      </CardContent>
    </Card>
  );
}
