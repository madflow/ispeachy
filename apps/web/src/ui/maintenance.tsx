import { calendarDate, dateTime } from "../lib/i18n";
import { useI18n } from "./i18n";
import { Preferences } from "./preferences";
import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MaintenanceView, MonitorView } from "@ispeachy/contracts";
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  Label,
  Select,
  SelectValue,
  SelectContent,
  SelectItem,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  AlertDialog,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@ispeachy/ui";
import { api } from "../lib/api";
import { Field, ValidatedForm, SelectTrigger, Checkbox } from "./form";

const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function localInput(value: number | null | undefined) {
  if (value == null) return "";
  const date = new Date(value);
  return new Date(value - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export function MaintenanceForm({
  monitors,
  onDone,
  window,
}: {
  monitors: MonitorView[];
  onDone: () => void;
  window?: MaintenanceView;
}) {
  const { t } = useI18n();

  const client = useQueryClient(),
    id = useId();
  const [kind, setKind] = useState(window?.recurrence ? "recurring" : "once");
  const rule = window?.recurrence;
  const save = useMutation({
    mutationFn: (form: FormData) => {
      const recurrence =
        kind === "recurring"
          ? {
              timeZone: form.get("recurrence.timeZone"),
              weekdays: form.getAll("recurrence.weekdays").map(Number),
              startTime: form.get("recurrence.startTime"),
              durationMinutes: Number(form.get("recurrence.durationMinutes")),
              startDate: form.get("recurrence.startDate"),
              endDate: form.get("recurrence.endDate") || null,
            }
          : null;
      return api("/api/v1/maintenance" + (window ? "/" + window.id : ""), {
        method: window ? "PUT" : "POST",
        body: JSON.stringify({
          title: form.get("title"),
          monitorIds: form.getAll("monitorIds"),
          enabled: window?.enabled ?? true,
          recurrence,
          ...(recurrence
            ? {}
            : {
                startsAt: new Date(String(form.get("startsAt"))).getTime(),
                endsAt: new Date(String(form.get("endsAt"))).getTime(),
              }),
        }),
      });
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["maintenance"] });
      void client.invalidateQueries({ queryKey: ["monitors"] });
      onDone();
    },
  });
  return (
    <ValidatedForm
      error={save.error}
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(new FormData(event.currentTarget));
      }}
    >
      <Field label={t("Title")} name="title" defaultValue={window?.title} required />
      <Field label={t("Schedule type")} name="scheduleType">
        <Select
          value={kind}
          items={[
            { value: "once", label: t("One-off") },
            { value: "recurring", label: t("Recurring") },
          ]}
          onValueChange={(value) => {
            if (value) setKind(value);
          }}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="once">{t("One-off")}</SelectItem>
            <SelectItem value="recurring">{t("Recurring")}</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      {kind === "once" ? (
        <>
          <Field
            label={t("Starts (local time)")}
            name="startsAt"
            type="datetime-local"
            defaultValue={localInput(window?.startsAt)}
            required
          />
          <Field
            label={t("Ends (local time)")}
            name="endsAt"
            type="datetime-local"
            defaultValue={localInput(window?.endsAt)}
            required
          />
          <p className="text-xs text-muted-foreground">
            {t("Stored in UTC. Checks continue; alerts are suppressed during this window.")}
          </p>
        </>
      ) : (
        <Field label={t("Recurring schedule")} name="recurrence" group>
          <Field
            label={t("Timezone")}
            name="recurrence.timeZone"
            required
            defaultValue={rule?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone}
            placeholder="Europe/Berlin"
            hint={t("Use an IANA timezone, such as Europe/Berlin, America/New_York or UTC.")}
          />
          <Field
            label={t("Weekdays")}
            name="recurrence.weekdays"
            group
            hint={t("Select all seven for a daily schedule. Days refer to when the window starts.")}
          >
            <div className="grid grid-cols-2 gap-2">
              {days.map((day, index) => (
                <div key={day} className="flex items-center gap-2">
                  <Checkbox
                    id={id + "-day-" + index}
                    name="recurrence.weekdays"
                    value={String(index)}
                    defaultChecked={rule ? rule.weekdays.includes(index) : true}
                  />
                  <Label htmlFor={id + "-day-" + index}>{t(day)}</Label>
                </div>
              ))}
            </div>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t("Start time")}
              name="recurrence.startTime"
              type="time"
              defaultValue={rule?.startTime ?? "02:00"}
              required
            />
            <Field
              label={t("Duration (wall-clock minutes)")}
              name="recurrence.durationMinutes"
              type="number"
              min={1}
              max={1440}
              defaultValue={rule?.durationMinutes ?? 60}
              required
            />
            <Field
              label={t("First start date")}
              name="recurrence.startDate"
              type="date"
              defaultValue={rule?.startDate ?? localInput(Date.now()).slice(0, 10)}
              required
            />
            <Field
              label={t("Last start date")}
              name="recurrence.endDate"
              type="date"
              defaultValue={rule?.endDate ?? ""}
              hint={t("Optional, inclusive; overnight windows may finish the next day.")}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              "Uses local wall-clock time, including overnight windows. During daylight-saving changes, missing minutes do not occur and repeated minutes match both times. Actual elapsed duration may vary.",
            )}
          </p>
        </Field>
      )}
      <Field label={t("Monitors")} name="monitorIds" group>
        <div className="max-h-40 space-y-2 overflow-auto">
          {monitors.map((monitor) => (
            <div key={monitor.id} className="flex items-center gap-2">
              <Checkbox
                id={id + "-monitor-" + monitor.id}
                name="monitorIds"
                value={monitor.id}
                defaultChecked={window?.monitorIds.includes(monitor.id) ?? false}
              />
              <Label htmlFor={id + "-monitor-" + monitor.id}>{monitor.name}</Label>
            </div>
          ))}
        </div>
      </Field>
      <p className="text-xs text-muted-foreground">
        {t(
          "Checks continue; alerts and uptime accounting use the existing maintenance rules. Pausing a schedule does not pause monitors.",
        )}
      </p>
      <Button type="submit" disabled={save.isPending}>
        {window ? t("Save schedule") : t("Schedule")}
      </Button>
    </ValidatedForm>
  );
}
export function MaintenanceList({ monitors }: { monitors: MonitorView[] }) {
  const { t, language } = useI18n();

  const client = useQueryClient();
  const [editing, setEditing] = useState<MaintenanceView | null>(null);
  const windows = useQuery({
    queryKey: ["maintenance"],
    queryFn: () => api<{ items: MaintenanceView[] }>("/api/v1/maintenance"),
  });
  const change = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled?: boolean }) =>
      api("/api/v1/maintenance/" + id, {
        method: enabled === undefined ? "DELETE" : "PATCH",
        ...(enabled === undefined ? {} : { body: JSON.stringify({ enabled }) }),
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["maintenance"] });
      void client.invalidateQueries({ queryKey: ["monitors"] });
    },
  });
  if (windows.isPending) return <p role="status">{t("Loading maintenance schedules…")}</p>;
  if (windows.error)
    return (
      <Alert variant="destructive">
        <AlertDescription>{t(windows.error.message)}</AlertDescription>
      </Alert>
    );
  return (
    <div className="space-y-3">
      {change.error && (
        <Alert variant="destructive">
          <AlertDescription>{t(change.error.message)}</AlertDescription>
        </Alert>
      )}
      {!windows.data.items.length && (
        <Card>
          <CardContent className="p-5">
            <h2 className="font-medium">{t("No maintenance windows")}</h2>
            <p className="text-sm text-muted-foreground">
              {t("Schedule maintenance to suppress alerts while checks continue.")}
            </p>
          </CardContent>
        </Card>
      )}
      {windows.data.items.map((window) => (
        <Card key={window.id} className="py-0">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 p-5">
            <div>
              <h2 className="font-medium">
                {window.title}
                {!window.enabled && (
                  <span className="ml-2 text-sm text-muted-foreground">{t("(Paused)")}</span>
                )}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {window.recurrence ? (
                  <>
                    {window.recurrence.weekdays.length === 7
                      ? t("Daily")
                      : window.recurrence.weekdays.map((day) => t(days[day] ?? "")).join(", ")}
                    {t(" at ")}
                    {window.recurrence.startTime}
                    {" · "}
                    {window.recurrence.durationMinutes}
                    {t(" min")}
                    {" · "}
                    {window.recurrence.timeZone}
                    {t(" · from ")}
                    {calendarDate(window.recurrence.startDate, language)}
                    {window.recurrence.endDate
                      ? t(" through ") + calendarDate(window.recurrence.endDate, language)
                      : ""}
                  </>
                ) : (
                  <>
                    {dateTime(window.startsAt!, language)} → {dateTime(window.endsAt!, language)}
                  </>
                )}
              </p>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setEditing(window)}>
                {t("Edit ")}
                <span className="sr-only">{window.title}</span>
              </Button>
              <Button
                variant="outline"
                disabled={change.isPending}
                onClick={() => change.mutate({ id: window.id, enabled: !window.enabled })}
              >
                {window.enabled ? t("Pause") : t("Resume")}
                <span className="sr-only"> {window.title}</span>
              </Button>
              <AlertDialog>
                <AlertDialogTrigger render={<Button variant="ghost" />}>
                  {t("Delete")}
                  <span className="sr-only"> {window.title}</span>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      {t("Delete {name}?", { name: window.title })}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      {t(
                        "This removes the schedule, not its monitors. Alerts will no longer be suppressed by it.",
                      )}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t("Cancel")}</AlertDialogCancel>
                    <AlertDialogAction
                      disabled={change.isPending}
                      onClick={() => change.mutate({ id: window.id })}
                    >
                      {t("Delete schedule")}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          </CardContent>
        </Card>
      ))}
      <Dialog
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
      >
        <DialogContent closeLabel={t("Close")} className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <Preferences />
            <DialogTitle>{t("Edit maintenance schedule")}</DialogTitle>
            <DialogDescription>
              {t("Changes affect future checks and alert suppression immediately.")}
            </DialogDescription>
          </DialogHeader>
          {editing && (
            <MaintenanceForm
              key={editing.id}
              window={editing}
              monitors={monitors}
              onDone={() => setEditing(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
