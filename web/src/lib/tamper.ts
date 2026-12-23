import type { AuditEvent } from "../api/types";

/** The parts of an event that a forger would want to change, in a fixed order. */
const record = (event: AuditEvent) => JSON.stringify([event.sequence, event.action, event.actorId, event.outcome, event.targetId, event.createdAt, event.changes]);
const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const link = async (previous: string, text: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(previous + text)));

export interface TamperReport {
  caughtAt: number;
  ms: number;
  field: string;
  originalValue: string;
  forgedValue: string;
  expectedHash: string;
  actualHash: string;
}

/**
 * A demonstration that never leaves this browser. It chains copies of a few events with SHA-256, forges one copy,
 * then checks the chain from the start until a hash no longer fits. The server and its log are not involved.
 */
export async function simulateTamper(events: AuditEvent[], sequence: number): Promise<TamperReport> {
  if (!globalThis.crypto?.subtle) throw new Error("This browser only computes hashes on a secure page. Open Heimdall over https or on localhost.");
  const hashes: string[] = [];
  for (const event of events) hashes.push(await link(hashes.at(-1) ?? "", record(event)));
  const original = events.find((event) => event.sequence === sequence);
  const originalValue = original?.outcome ?? "success";
  const forgedValue = originalValue === "success" ? "denied" as const : "success" as const;
  const forged = events.map((event) => (event.sequence === sequence ? { ...event, outcome: forgedValue } : event));

  const start = performance.now();
  let previous = "";
  for (const [i, event] of forged.entries()) {
    previous = await link(previous, record(event));
    if (previous !== hashes[i]) {
      return {
        caughtAt: event.sequence,
        ms: performance.now() - start,
        field: "Outcome",
        originalValue,
        forgedValue,
        expectedHash: hashes[i]!,
        actualHash: previous,
      };
    }
  }
  throw new Error("The forged copy went unnoticed.");
}
/** One decimal while it is short, because hashing a handful of events takes less than a millisecond. */
export const briefly = (ms: number) => `${ms < 10 ? Math.max(0.1, ms).toFixed(1) : Math.round(ms)} ms`;
