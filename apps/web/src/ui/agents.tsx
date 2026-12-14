import { useI18n } from "./i18n";
import { Preferences } from "./preferences";
import { dateTime, translate, type Language } from "../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AgentView } from "@ispeachy/contracts";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Label,
} from "@ispeachy/ui";
import { ApiError, api } from "../lib/api";
import { enrollmentCommands, enrollmentGrant, type EnrollmentGrant } from "../lib/agent-enrollment";
import { Field, Input, ValidatedForm } from "./form";

const time = (value: number | null, language: Language) =>
  value === null ? translate(language, "Never") : dateTime(value, language);
type Inventory = { items: AgentView[] };
type Action = { kind: "create" | "renew" | "revoke"; agent?: AgentView; opener: HTMLElement };
type Phase =
  | { kind: "confirm" }
  | { kind: "secret"; grant: EnrollmentGrant; revision: number; deadline: number }
  | { kind: "forgotten"; reason: string };

export function AgentsPanel() {
  const { t, language } = useI18n();

  const client = useQueryClient();
  const agents = useQuery({
    queryKey: ["agents"],
    queryFn: ({ signal }) => api<Inventory>("/api/v1/agents", { signal }),
    refetchInterval: 30000,
  });
  const [action, setAction] = useState<Action | null>(null);
  const add = useRef<HTMLButtonElement>(null);
  const items = agents.data?.items ?? [];
  const unauthorized =
    agents.error instanceof ApiError &&
    ["UNAUTHORIZED", "FORBIDDEN"].includes(agents.error.code ?? "");
  useEffect(() => {
    if (unauthorized) setAction(null);
  }, [unauthorized]);
  const close = () => {
    const opener = action?.opener;
    setAction(null);
    requestAnimationFrame(() =>
      (opener?.isConnected && !opener.hasAttribute("disabled") ? opener : add.current)?.focus(),
    );
  };
  return (
    <section aria-label={t("Agent inventory")} className="space-y-5">
      <p className="max-w-3xl text-sm text-muted-foreground">
        {t(
          "Outbound agents run explicitly assigned checks. Online means a heartbeat within 90 seconds, not that monitored targets are healthy. Offline, renewed or revoked agents never fall back to another executor; missed checks eventually show stale coverage, not assumed DOWN.",
        )}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          ref={add}
          disabled={!agents.data || agents.isError || items.length >= 20}
          onClick={(event) => setAction({ kind: "create", opener: event.currentTarget })}
        >
          {t("Add agent")}
        </Button>
        <Button
          variant="outline"
          disabled={agents.isFetching}
          onClick={() => void agents.refetch()}
        >
          {t("Refresh agents")}
        </Button>
        <span className="text-sm text-muted-foreground">
          {items.length}
          {t(" / 20 inventory slots (revoked records included)")}
        </span>
        <a href="/docs/agents" className="text-sm underline">
          {t("Agent setup and security")}
        </a>
      </div>
      <p className="text-xs text-muted-foreground">
        {t("Inventory refreshed: ")}
        {time(agents.dataUpdatedAt || null, language)}
        {t(". Refreshes every 30 seconds while visible.")}
      </p>
      {agents.isPending && <p role="status">{t("Loading agents…")}</p>}
      {agents.error && (
        <Alert variant="destructive">
          <AlertDescription>
            {t("Could not refresh agents. Any displayed inventory may be outdated.")}{" "}
            {t(agents.error.message)}
          </AlertDescription>
        </Alert>
      )}
      {agents.data && items.length === 0 && (
        <p>{t("No agents yet. Add an agent to generate a one-time enrollment token.")}</p>
      )}
      {items.length >= 20 && (
        <p role="status">
          {t(
            "Agent inventory is full. Renew an existing record to reuse its slot; revoking does not free a slot.",
          )}
        </p>
      )}
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        {items.map((agent) => (
          <Card key={agent.id} data-agent-id={agent.id} className="min-w-0 py-0">
            <CardContent className="space-y-4 p-6">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h2 className="min-w-0 break-words font-medium">{agent.name}</h2>
                <Badge variant={agent.status === "revoked" ? "destructive" : "secondary"}>
                  {t(agent.status)}
                </Badge>
              </div>
              <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                <dt>{t("Agent ID")}</dt>
                <dd className="break-all font-mono text-xs">{agent.id}</dd>
                <dt>{t("Version")}</dt>
                <dd className="break-all">{agent.version ?? t("Not reported")}</dd>
                <dt>{t("Last heartbeat")}</dt>
                <dd>{time(agent.lastSeen, language)}</dd>
                <dt>{t("Enrolled")}</dt>
                <dd>{time(agent.enrolledAt, language)}</dd>
                {agent.revokedAt !== null && (
                  <>
                    <dt>{t("Revoked")}</dt>
                    <dd>{time(agent.revokedAt, language)}</dd>
                  </>
                )}
                {agent.enrollmentExpiresAt !== null && (
                  <>
                    <dt>{t("Enrollment expires")}</dt>
                    <dd>{time(agent.enrollmentExpiresAt, language)}</dd>
                  </>
                )}
              </dl>
              <div>
                <p className="mb-2 text-xs text-muted-foreground">
                  {t("Capabilities (last reported)")}
                </p>
                <div className="flex flex-wrap gap-2">
                  {agent.capabilities.length ? (
                    agent.capabilities.map((capability) => (
                      <Badge key={capability} variant="outline">
                        {capability}
                      </Badge>
                    ))
                  ) : (
                    <span className="text-sm">{t("Not reported")}</span>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={unauthorized}
                  aria-label={t("Renew enrollment for {name}", { name: agent.name })}
                  onClick={(event) =>
                    setAction({ kind: "renew", agent, opener: event.currentTarget })
                  }
                >
                  {t("Renew enrollment")}
                </Button>
                <Button
                  variant="destructive"
                  disabled={agent.revokedAt !== null || unauthorized}
                  aria-label={t("Revoke {name}", { name: agent.name })}
                  onClick={(event) =>
                    setAction({ kind: "revoke", agent, opener: event.currentTarget })
                  }
                >
                  {t("Revoke")}
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
      {action && !unauthorized && (
        <AgentAction
          key={`${action.kind}:${action.agent?.id ?? "new"}`}
          action={action}
          inventory={agents.data}
          revision={client.getQueryState(["agents"])?.dataUpdateCount ?? 0}
          onClose={close}
        />
      )}
    </section>
  );
}

function AgentAction({
  action,
  inventory,
  revision,
  onClose,
}: {
  action: Action;
  inventory: Inventory | undefined;
  revision: number;
  onClose: () => void;
}) {
  const { t } = useI18n();

  const client = useQueryClient();
  const [phase, setPhase] = useState<Phase>({ kind: "confirm" });
  const [error, setError] = useState<Error | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false),
    hidden = useRef(false),
    request = useRef<AbortController | null>(null);
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["agents"] });
    void client.invalidateQueries({ queryKey: ["monitors"] });
    void client.invalidateQueries({ queryKey: ["monitor"] });
  };
  useEffect(() => {
    const forget = () => {
      hidden.current = true;
      request.current?.abort();
      setPhase((previous) =>
        previous.kind === "secret" || busy.current
          ? {
              kind: "forgotten",
              reason:
                "Enrollment token hidden or request interrupted. The request may have succeeded; refresh inventory and renew that record if you need another token.",
            }
          : previous,
      );
    };
    const visibility = () => {
      if (document.hidden) forget();
    };
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) forget();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", forget);
    window.addEventListener("pageshow", restored);
    return () => {
      request.current?.abort();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", forget);
      window.removeEventListener("pageshow", restored);
    };
  }, []);
  useEffect(() => {
    if (phase.kind !== "secret") return;
    const expire = () => {
      if (Date.now() >= phase.grant.expiresAt || performance.now() >= phase.deadline)
        setPhase({
          kind: "forgotten",
          reason: "Enrollment token expired. Close and renew enrollment to obtain another token.",
        });
    };
    expire();
    const timer = setInterval(expire, 1000);
    return () => clearInterval(timer);
  }, [phase]);
  useEffect(() => {
    if (phase.kind !== "secret" || revision <= phase.revision) return;
    const current = inventory?.items.find((agent) => agent.id === phase.grant.id);
    if (
      current &&
      (current.enrolledAt !== null ||
        current.revokedAt !== null ||
        current.enrollmentExpiresAt !== phase.grant.expiresAt)
    )
      setPhase({
        kind: "forgotten",
        reason:
          "This enrollment token is no longer active. It was consumed, revoked or replaced; refresh inventory before renewing.",
      });
  }, [inventory, revision, phase]);
  const submit = async (form: FormData) => {
    if (busy.current || phase.kind !== "confirm") return;
    busy.current = true;
    hidden.current = false;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError(null);
    try {
      const data = await api<unknown>(
        action.kind === "create"
          ? "/api/v1/agents"
          : `/api/v1/agents/${action.agent!.id}${action.kind === "renew" ? "/enrollment" : ""}`,
        {
          method: action.kind === "revoke" ? "DELETE" : "POST",
          ...(action.kind === "create" ? { body: JSON.stringify({ name: form.get("name") }) } : {}),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        },
      );
      if (controller.signal.aborted || hidden.current || document.hidden) return;
      if (action.kind === "revoke") onClose();
      else {
        const grant = enrollmentGrant(data);
        // Raw token responses never enter a React Query query/mutation cache or storage.
        setPhase({
          kind: "secret",
          grant,
          revision: client.getQueryState(["agents"])?.dataUpdateCount ?? 0,
          deadline: performance.now() + 600000,
        });
      }
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(
          failure instanceof ApiError
            ? failure
            : new Error(
                "The request could not be confirmed. It may have succeeded. Refresh inventory before retrying; renew the record if you need another enrollment token.",
              ),
        );
    } finally {
      refresh();
      busy.current = false;
      if (!controller.signal.aborted) setPending(false);
    }
  };
  const title =
    phase.kind !== "confirm"
      ? "Enrollment instructions"
      : action.kind === "create"
        ? "Add agent"
        : action.kind === "renew"
          ? "Renew agent enrollment"
          : "Revoke agent";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        closeLabel={t("Close")}
        className="max-h-[90vh] min-w-0 overflow-auto sm:max-w-xl"
      >
        <DialogHeader>
          <Preferences />
          <DialogTitle>{t(title)}</DialogTitle>
          <DialogDescription>
            {action.kind === "create"
              ? t(
                  "Create an inventory record. Enrollment and monitor assignment are separate actions.",
                )
              : t("Manage {name}. This does not change its monitors' executor assignments.", {
                  name: action.agent!.name,
                })}
          </DialogDescription>
        </DialogHeader>
        {phase.kind === "secret" ? (
          <EnrollmentSecret grant={phase.grant} onClose={onClose} />
        ) : phase.kind === "forgotten" ? (
          <div className="space-y-4">
            <p role="status">{t(phase.reason)}</p>
            <Button onClick={onClose}>{t("Done, close")}</Button>
          </div>
        ) : (
          <ValidatedForm
            error={error}
            className="space-y-4"
            onSubmit={(event) => {
              void submit(new FormData(event.currentTarget));
            }}
          >
            {action.kind === "create" ? (
              <Field
                label={t("Name")}
                name="name"
                required
                hint={t(
                  "A recognizable label, up to 80 characters. Inventory is limited to 20 records, including revoked agents.",
                )}
              />
            ) : (
              <Alert variant="destructive">
                <AlertDescription>
                  {action.kind === "renew"
                    ? t(
                        "Stop the agent first. Confirming immediately invalidates its old credential, outstanding enrollment token and jobs, including for an online agent. Revoked records are reactivated for enrollment. After stopping the old process, securely archive/remove its old credential.json before re-enrolling into the same state directory.",
                      )
                    : t(
                        "Confirming immediately invalidates this agent's credential, enrollment token and jobs. Its inventory record remains and still uses a slot. Assigned checks stop until you explicitly renew/re-enroll this agent or change their assignment.",
                      )}{" "}
                  {t("No automatic reassignment, target DOWN or executor fallback is performed.")}
                </AlertDescription>
              </Alert>
            )}
            <p className="text-xs text-muted-foreground">
              {t(
                "Requests are not automatically retried. If a response is lost or you close during a request, refresh inventory before retrying; the server may already have applied the change.",
              )}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                {t("Cancel")}
              </Button>
              <Button
                type="submit"
                variant={action.kind === "create" ? "default" : "destructive"}
                disabled={pending}
              >
                {pending
                  ? t("Working…")
                  : action.kind === "create"
                    ? t("Create agent")
                    : action.kind === "renew"
                      ? t("Confirm renewal")
                      : t("Confirm revocation")}
              </Button>
            </div>
          </ValidatedForm>
        )}
      </DialogContent>
    </Dialog>
  );
}

function EnrollmentSecret({ grant, onClose }: { grant: EnrollmentGrant; onClose: () => void }) {
  const { t, language } = useI18n();

  const client = useQueryClient();
  const [reveal, setReveal] = useState(false),
    [copyStatus, setCopyStatus] = useState("");
  const commands = enrollmentCommands(location.origin, grant.id);
  const heading = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus("Copied. Clear your clipboard after enrollment.");
    } catch {
      setCopyStatus("Copy failed. Select and copy the text manually.");
    }
  };
  return (
    <div className="min-w-0 space-y-4">
      <p ref={heading} tabIndex={-1}>
        {t(
          "Save the enrollment token now. It is shown only in this dialog, is single-use and expires at",
        )}{" "}
        {time(grant.expiresAt, language)}
        {t(
          ". Closing, navigating away or hiding this page removes it. Expiry is enforced by the server; displayed times use this browser's clock.",
        )}
      </p>
      <div className="space-y-2">
        <Label htmlFor="agent-enrollment-token">{t("Enrollment token")}</Label>
        <Input
          id="agent-enrollment-token"
          type={reveal ? "text" : "password"}
          value={grant.enrollmentToken}
          readOnly
          autoComplete="off"
          spellCheck={false}
        />
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            aria-pressed={reveal}
            onClick={() => setReveal((value) => !value)}
          >
            {reveal ? t("Hide token") : t("Reveal token")}
          </Button>
          <Button variant="outline" onClick={() => void copy(grant.enrollmentToken)}>
            {t("Copy token")}
          </Button>
        </div>
      </div>
      <p className="text-sm">
        {t(
          "From the repository root, run these Bash commands on the trusted agent host. Paste the token only at the hidden prompt, not into command arguments or shell history. Use a dedicated owner-only state directory; stop any previous process before replacing an old credential.",
        )}{" "}
        <a className="underline" href="/docs/agents">
          {t("Node/Docker setup and re-enrollment instructions")}
        </a>
        .
      </p>
      {commands ? (
        <>
          <pre
            tabIndex={0}
            aria-label={t("Enrollment commands")}
            className="max-w-full overflow-x-auto rounded-lg bg-muted p-3 text-xs"
          >
            <code>{commands}</code>
          </pre>
          <Button variant="outline" onClick={() => void copy(commands)}>
            {t("Copy setup commands")}
          </Button>
        </>
      ) : (
        <p role="alert">
          {t(
            "Use an HTTPS application origin for the agent. This HTTP origin is not eligible for enrollment commands; only explicit loopback development opt-in is supported.",
          )}
        </p>
      )}
      <p role="status" className="text-sm">
        {t(copyStatus)}
      </p>
      <p className="text-xs text-muted-foreground">
        {t(
          "No token is stored in browser storage or the query cache. Clipboard contents are under your control. Once enrolled and reporting capabilities, explicitly select this agent in a monitor's Executor field; nothing is assigned automatically.",
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          onClick={() => void client.invalidateQueries({ queryKey: ["agents"] })}
        >
          {t("Check enrollment status")}
        </Button>
        <Button onClick={onClose}>{t("Done, close")}</Button>
      </div>
    </div>
  );
}
