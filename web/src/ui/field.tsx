import { Check, Circle, Eye, EyeOff, LockKeyhole, type LucideIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useId, useState } from "react";
import { ErrorNote } from "./states";

interface FieldProps extends Omit<ComponentProps<"input">, "id"> { label: string; hint?: ReactNode; error?: ReactNode;
  /** Shown inside, on the left. The field is then a pill, as on the pages outside the dashboard. */
  icon?: LucideIcon | undefined;
}

export function Field({ label, hint, error, type, icon: Icon, ...rest }: FieldProps) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const secret = type === "password";
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-cell font-medium">{label}</label>
      <div className="relative">
        {Icon && <Icon className="pointer-events-none absolute top-1/2 left-5 size-[18px] -translate-y-1/2 text-faint" aria-hidden />}
        <input
          id={id} type={secret && shown ? "text" : type} className={`field ${Icon ? "min-h-[52px]! rounded-full! pl-13!" : ""} ${secret ? (Icon ? "pr-14!" : "pr-11!") : ""}`}
          aria-invalid={error ? true : undefined} aria-describedby={`${id}-more`} {...rest}
        />
        {secret && (
          <button
            type="button" onClick={() => setShown(!shown)} aria-label={shown ? "Hide password" : "Show password"}
            className={`absolute inset-y-0 flex w-11 items-center justify-center rounded-full text-faint hover:text-ink ${Icon ? "right-2" : "right-0"}`}
          >
            {shown ? <EyeOff className="size-[18px]" aria-hidden /> : <Eye className="size-[18px]" aria-hidden />}
          </button>
        )}
      </div>
      <div id={`${id}-more`}>
        {error && <ErrorNote>{error}</ErrorNote>}
        {hint && <div className="text-caption text-muted">{hint}</div>}
      </div>
    </div>
  );
}

/** What the API asks of a new password (src/http/input.ts there), in the same order. */
export const PASSWORD_RULES: readonly { label: string; test: (password: string) => boolean }[] = [
  { label: "At least 15 characters", test: (password) => [...password].length >= 15 },
  { label: "1 uppercase letter (A–Z)", test: (password) => /[A-Z]/.test(password) },
  { label: "1 lowercase letter (a–z)", test: (password) => /[a-z]/.test(password) },
  { label: "1 number (0–9)", test: (password) => /[0-9]/.test(password) },
  { label: "1 special character (!@#$)", test: (password) => /[^\p{L}\p{M}\p{N}]/u.test(password) },
];

/** A new password, with its rules ticked off as they are met. The form cannot be sent before all of them are. */
export function NewPasswordField({ value, onChange, label = "Password", error, pill = false }: {
  value: string; onChange: (value: string) => void; label?: string; error?: ReactNode; pill?: boolean;
}) {
  const missing = PASSWORD_RULES.filter(({ test }) => !test(value));
  // The browser blocks the form and shows this. For an empty field it has its own words.
  const problem = value && missing.length > 0 ? `Still missing: ${missing.map(({ label }) => label.replace(/^At/, "at")).join(", ")}.` : "";
  return (
    <Field
      label={label} type="password" autoComplete="new-password" required maxLength={128} ref={(input) => input?.setCustomValidity(problem)}
      value={value} onChange={(event) => onChange(event.target.value)} error={error} icon={pill ? LockKeyhole : undefined}
      hint={
        <ul aria-label="Password rules" className="grid gap-x-4 gap-y-1 pt-1 sm:grid-cols-2">
          {PASSWORD_RULES.map((rule) => {
            const met = !missing.includes(rule);
            return (
              <li key={rule.label} className={`flex items-center gap-2 transition-colors duration-150 sm:last:col-span-2 ${met ? "text-verified" : ""}`}>
                {met ? <Check className="size-4 shrink-0" strokeWidth={2.75} aria-hidden /> : <Circle className="size-4 shrink-0 scale-75 text-faint" aria-hidden />}
                <span>{rule.label}<span className="sr-only">{met ? ", met" : ", not met yet"}</span></span>
              </li>
            );
          })}
        </ul>
      }
    />
  );
}

export function Select({ label, className = "", hideLabel, ...rest }: ComponentProps<"select"> & { label: string; hideLabel?: boolean }) {
  const id = useId();
  return (
    <div className={`space-y-1.5 ${className}`}>
      <label htmlFor={id} className={hideLabel ? "sr-only" : "block text-cell font-medium"}>{label}</label>
      <select id={id} className="field" {...rest} />
    </div>
  );
}
