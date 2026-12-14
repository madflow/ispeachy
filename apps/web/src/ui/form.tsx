import { useI18n } from "./i18n";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  Alert,
  AlertDescription,
  Input as BaseInput,
  Textarea as BaseTextarea,
  SelectTrigger as BaseSelectTrigger,
  Checkbox as BaseCheckbox,
  Label,
} from "@ispeachy/ui";
import { validationMessage, type ValidationIssue } from "@ispeachy/contracts/validation";
import { ApiError } from "../lib/api";

const emptyIssues: ValidationIssue[] = [];
const ValidationContext = createContext<{
  submittedError: Error | null | undefined;
  issues: ValidationIssue[];
} | null>(null);
const FieldContext = createContext<{
  id: string;
  name: string;
  describedBy?: string;
  invalid: boolean;
  group?: boolean;
} | null>(null);
export const useFormValidation = () => useContext(ValidationContext);

function fieldName(path: (string | number)[]): string {
  if (path[0] === "agentId") return "executor";
  if (path[0] === "recurrence" && typeof path[1] === "string") return `recurrence.${path[1]}`;
  if (path[0] === "jsonAssertions" && typeof path[1] === "number") {
    const part =
      path[2] === "pointer" ? "Pointer" : path[2] === "operator" ? "Operator" : "Expected";
    return `json${part}${path[1]}`;
  }
  return typeof path[0] === "string" ? path[0] : "";
}
const fieldLabels: Record<string, string> = {
  name: "Name",
  type: "Type",
  executor: "Executor",
  host: "Host",
  port: "Port",
  url: "URL",
  wsMode: "WebSocket check",
  wsSend: "Text to send",
  wsExpected: "Expected text",
  wsMatch: "Text matching",
  tlsWarnDays: "Expiry warning (days)",
  tlsFailDays: "Expiry failure (days)",
  dnsName: "DNS name",
  dnsRecord: "Record type",
  resolver: "Resolver IP",
  expectedAnswers: "Expected answers",
  dnsMatch: "Answer matching",
  jsonAssertions: "JSON assertions",
  interval: "Interval (seconds)",
  failureThreshold: "Failures before DOWN",
  recoveryThreshold: "Successes before recovery",
  retryInterval: "Retry interval (seconds)",
  timeout: "Timeout (seconds)",
  grace: "Grace period",
  tags: "Tags",
  channelIds: "Notification channels",
  method: "Method",
  headers: "Headers (JSON)",
  body: "Request body",
  keyword: "Expected keyword",
  invert: "Invert assertion",
  statusMin: "Minimum status",
  statusMax: "Maximum status",
  title: "Title",
  slug: "Slug",
  description: "Description",
  published: "Published",
  monitorIds: "Monitors",
  startsAt: "Starts (local time)",
  endsAt: "Ends (local time)",
  recurrence: "Recurring schedule",
  "recurrence.timeZone": "Timezone",
  "recurrence.weekdays": "Weekdays",
  "recurrence.startTime": "Start time",
  "recurrence.durationMinutes": "Duration (wall-clock minutes)",
  "recurrence.startDate": "First start date",
  "recurrence.endDate": "Last start date",
  token: "Token",
  chatId: "Chat ID",
  secret: "Signing secret",
  topic: "Topic",
  message: "Message",
  email: "Email",
  password: "Password",
};
function fieldLabel(path: (string | number)[]) {
  const name = fieldName(path);
  const assertion = /^json(Pointer|Operator|Expected)(\d+)$/.exec(name);
  if (assertion)
    return `JSON assertion ${Number(assertion[2]) + 1} ${assertion[1] === "Expected" ? "expected value" : assertion[1]?.toLowerCase()}`;
  return Object.hasOwn(fieldLabels, name) ? (fieldLabels[name] ?? "Form") : "Form";
}
function nativeIssues(form: HTMLFormElement): ValidationIssue[] {
  const result: ValidationIssue[] = [];
  for (const element of Array.from(form.elements)) {
    if (
      !(
        element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement ||
        element instanceof HTMLSelectElement
      ) ||
      !element.willValidate ||
      element.validity.valid
    )
      continue;
    const v = element.validity;
    const message = v.valueMissing
      ? "Enter a value for this field."
      : v.badInput
        ? element instanceof HTMLInputElement && element.type === "number"
          ? "Enter a valid number."
          : "Enter a valid date and time."
        : v.typeMismatch
          ? element instanceof HTMLInputElement && element.type === "email"
            ? "Enter a valid email address."
            : "Enter a complete URL beginning with http:// or https://."
          : v.rangeUnderflow
            ? `Enter ${element.getAttribute("min")} or more.`
            : v.rangeOverflow
              ? `Enter ${element.getAttribute("max")} or less.`
              : v.stepMismatch
                ? element instanceof HTMLInputElement && element.type === "number"
                  ? "Enter a whole number."
                  : "Enter a valid date and time."
                : "Use the required format for this field.";
    const name = element.dataset.validationField ?? element.name;
    // Draft assertion controls have UI-only names; server paths are mapped separately.
    result.push({ path: [name], message });
    if (result.length === 20) break;
  }
  return result;
}

export function ValidatedForm({
  error,
  children,
  onSubmit,
  ...props
}: ComponentProps<"form"> & { error: Error | null | undefined }) {
  const { t } = useI18n();

  const ref = useRef<HTMLFormElement>(null);
  const [localError, setLocalError] = useState<ApiError | null>(null);
  const activeError = localError ?? error;
  const issues =
    activeError instanceof ApiError && activeError.code === "VALIDATION"
      ? activeError.details
      : emptyIssues;
  useEffect(() => {
    if (!activeError || !ref.current) return;
    const form = ref.current;
    const invalid =
      form.querySelector<HTMLElement>(
        'input[aria-invalid="true"], textarea[aria-invalid="true"], button[aria-invalid="true"], select[aria-invalid="true"]',
      ) ?? form.querySelector<HTMLElement>('[aria-invalid="true"]');
    // Advanced HTTP fields may be unmounted in a collapsed panel. Open any panels
    // containing validation errors before focusing, using their accessible trigger.
    for (const panel of form.querySelectorAll<HTMLElement>('[data-slot="collapsible"]')) {
      if (
        panel.querySelector('[aria-invalid="true"]') ||
        (issues.some((issue) =>
          ["headers", "body", "method", "statusMin", "statusMax", "invert"].includes(
            String(issue.path[0]),
          ),
        ) &&
          panel.dataset.validationSection === "http")
      ) {
        panel
          .querySelector<HTMLButtonElement>(
            '[data-slot="collapsible-trigger"][aria-expanded="false"]',
          )
          ?.click();
      }
    }
    const frame = requestAnimationFrame(() => {
      const target = invalid?.isConnected
        ? invalid
        : form.querySelector<HTMLElement>('[aria-invalid="true"]');
      (target && target.getClientRects().length
        ? target
        : form.querySelector<HTMLElement>("[data-validation-summary]")
      )?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [activeError, issues]);
  return (
    <ValidationContext.Provider value={{ submittedError: error, issues }}>
      <form
        {...props}
        ref={ref}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const details = nativeIssues(event.currentTarget);
          if (details.length) {
            setLocalError(new ApiError(validationMessage, "VALIDATION", details));
            return;
          }
          setLocalError(null);
          onSubmit?.(event);
        }}
      >
        {activeError && (
          <Alert variant="destructive" role="alert" tabIndex={-1} data-validation-summary>
            <AlertDescription>
              <p>{t(activeError.message)}</p>
              {issues.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-4">
                  {issues.map((issue, index) => (
                    <li key={index}>
                      <button
                        type="button"
                        className="text-left underline underline-offset-2"
                        onClick={() => {
                          const target = Array.from(
                            ref.current?.querySelectorAll<HTMLElement>("[data-validation-field]") ??
                              [],
                          ).find((node) => node.dataset.validationField === fieldName(issue.path));
                          (
                            target ??
                            ref.current?.querySelector<HTMLElement>("[data-validation-summary]")
                          )?.focus();
                        }}
                      >
                        <span className="font-medium">{t(fieldLabel(issue.path))}: </span>
                        <span>{t(issue.message)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </AlertDescription>
          </Alert>
        )}
        {children}
      </form>
    </ValidationContext.Provider>
  );
}

export function Field({
  label,
  name,
  children,
  hint,
  group,
  ...props
}: {
  label: string;
  name: string;
  children?: ReactNode;
  hint?: string;
  group?: boolean;
  type?: string;
  defaultValue?: string | number;
  required?: boolean;
  placeholder?: string;
  min?: number;
  max?: number;
}) {
  const { t } = useI18n();

  const id = useId();
  const validation = useFormValidation();
  const messages = [
    ...new Set(
      (validation?.issues ?? [])
        .filter((issue) => fieldName(issue.path) === name)
        .map((issue) => issue.message),
    ),
  ];
  const describedBy =
    [hint && `${id}-hint`, messages.length > 0 && `${id}-error`].filter(Boolean).join(" ") ||
    undefined;
  const content = (
    <>
      {group ? (
        <legend className="mb-2 text-sm font-medium">{label}</legend>
      ) : (
        <Label htmlFor={id}>{label}</Label>
      )}
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {children ?? <Input name={name} {...props} />}
      {messages.length > 0 && (
        <div id={`${id}-error`} className="text-sm text-destructive">
          {messages.map((message) => (
            <p key={message}>{t(message)}</p>
          ))}
        </div>
      )}
    </>
  );
  return (
    <FieldContext.Provider value={{ id, name, invalid: messages.length > 0, describedBy, group }}>
      {group ? (
        <fieldset
          id={id}
          tabIndex={-1}
          data-validation-field={name}
          aria-invalid={messages.length > 0 || undefined}
          aria-describedby={describedBy}
          className="space-y-2"
        >
          {content}
        </fieldset>
      ) : (
        <div className="space-y-2">{content}</div>
      )}
    </FieldContext.Provider>
  );
}
function useControl(
  props: {
    id?: string;
    "aria-describedby"?: string;
    "aria-invalid"?: ComponentProps<"input">["aria-invalid"];
  },
  checkbox = false,
) {
  const field = useContext(FieldContext);
  return field
    ? {
        id: checkbox && field.group ? props.id : field.id,
        "data-validation-field": field.name,
        "aria-invalid": field.invalid || props["aria-invalid"] || undefined,
        "aria-describedby":
          [props["aria-describedby"], field.describedBy].filter(Boolean).join(" ") || undefined,
      }
    : {};
}
export function Input(props: ComponentProps<typeof BaseInput>) {
  return <BaseInput {...props} {...useControl(props)} />;
}
export function Textarea(props: ComponentProps<typeof BaseTextarea>) {
  return <BaseTextarea {...props} {...useControl(props)} />;
}
export function SelectTrigger(props: ComponentProps<typeof BaseSelectTrigger>) {
  return <BaseSelectTrigger {...props} {...useControl(props)} />;
}
export function Checkbox(props: ComponentProps<typeof BaseCheckbox>) {
  return <BaseCheckbox {...props} {...useControl(props, true)} />;
}
