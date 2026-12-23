import { Eye, EyeOff } from "lucide-react";
import { type ComponentProps, type ReactNode, useId, useState } from "react";
import { ErrorNote } from "./states";

interface FieldProps extends Omit<ComponentProps<"input">, "id"> { label: string; hint?: ReactNode; error?: ReactNode }

export function Field({ label, hint, error, type, ...rest }: FieldProps) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const secret = type === "password";
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-cell font-medium">{label}</label>
      <div className="relative">
        <input
          id={id} type={secret && shown ? "text" : type} className={`field ${secret ? "pr-11" : ""}`}
          aria-invalid={error ? true : undefined} aria-describedby={`${id}-more`} {...rest}
        />
        {secret && (
          <button
            type="button" onClick={() => setShown(!shown)} aria-label={shown ? "Hide password" : "Show password"}
            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-control text-faint hover:text-ink"
          >
            {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </button>
        )}
      </div>
      <div id={`${id}-more`}>
        {error ? <ErrorNote>{error}</ErrorNote> : hint && <div className="text-caption text-muted">{hint}</div>}
      </div>
    </div>
  );
}

export const MIN_PASSWORD = 15;

/** A new password. Length is the only rule, and pasting from a password manager is welcome. */
export function NewPasswordField({ value, onChange, label = "Password", error }: {
  value: string; onChange: (value: string) => void; label?: string; error?: ReactNode;
}) {
  const length = [...value].length;
  const enough = length >= MIN_PASSWORD;
  return (
    <Field
      label={label} type="password" autoComplete="new-password" required minLength={MIN_PASSWORD} maxLength={128}
      value={value} onChange={(event) => onChange(event.target.value)} error={error}
      hint={
        <span className="flex items-center gap-2">
          <span className="h-1 w-16 shrink-0 overflow-hidden rounded-full bg-active" aria-hidden>
            <span className={`block h-full origin-left transition-transform duration-150 ${enough ? "bg-verified" : "bg-gold"}`}
              style={{ transform: `scaleX(${Math.min(1, length / MIN_PASSWORD)})` }} />
          </span>
          <span>{enough ? "Long enough. Known leaked passwords are refused." : <>At least 15 characters, <span className="tabular-nums">{MIN_PASSWORD - length}</span> to go.</>}</span>
        </span>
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
