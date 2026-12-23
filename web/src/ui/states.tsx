import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { ApiError, StepUpCancelled } from "../api/client";
import { BiometricError } from "../lib/biometric";
import { Button } from "./button";

/** The server's own words (or a clear local biometric message) when meant for people, and nothing technical otherwise. */
export function errorText(error: unknown): string | null {
  if (!error || error instanceof StepUpCancelled) return null;
  if (error instanceof ApiError || error instanceof BiometricError) return error.message;
  return "Something went wrong. Try again.";
}

export function ErrorNote({ error, children, className = "" }: { error?: unknown; children?: ReactNode; className?: string }) {
  const text = children ?? errorText(error);
  return text ? (
    <p role="alert" className={`flex items-start gap-2 text-cell text-threat ${className}`}>
      <CircleAlert className="mt-px size-4 shrink-0" aria-hidden /><span>{text}</span>
    </p>
  ) : null;
}

export function ErrorPanel({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div className="panel flex flex-col items-start gap-4 p-6">
      <ErrorNote error={error} />
      <Button onClick={onRetry}>Try again</Button>
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
      <h3 className="text-[19px]">{title}</h3>
      {children && <p className="max-w-[48ch] text-cell text-muted">{children}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function NoAccess({ what }: { what: string }) {
  return (
    <div className="panel">
      <Empty title={`Your role does not include ${what}`}>Ask an Owner or Admin of this company if you need it.</Empty>
    </div>
  );
}

export const SkeletonRows = ({ rows = 6 }: { rows?: number }) => (
  <div role="status" aria-label="Loading" className="divide-y divide-line">
    {Array.from({ length: rows }, (_, i) => (
      <div key={i} className="flex items-center gap-4 px-6 py-4">
        <div className="skeleton size-6 shrink-0" />
        <div className="flex-1 space-y-2"><div className="skeleton h-3 w-2/5" /><div className="skeleton h-3 w-3/5" /></div>
        <div className="skeleton hidden h-3 w-24 sm:block" />
      </div>
    ))}
  </div>
);
