/** Turns an audit export into a file, one batch at a time. */
import type { AuditEvent, AuditExport } from "./service.js";

const CSV_COLUMNS = [
  "sequence", "id", "createdAt", "severity", "action", "outcome", "actorType", "actorId", "sessionId", "targetType",
  "targetId", "changes", "ip", "userAgent", "requestId", "previousHash", "hash",
] as const satisfies (keyof AuditEvent)[];

/**
 * Spreadsheets run a cell as a formula if it starts with one of these, also after spaces, and also
 * in the full-width forms used with East Asian keyboards. Tab, CR and LF can start a new cell.
 */
const FORMULA = /^(?:[\t\r\n]|\s*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20])/;

/** One CSV cell. A leading apostrophe makes a spreadsheet show the value as text. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  return `"${(FORMULA.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
}

const csvLine = (cells: readonly unknown[]) => `${cells.map(csvCell).join(",")}\r\n`;

async function* toCsv({ batches }: AuditExport) {
  yield csvLine(CSV_COLUMNS);
  for await (const events of batches) {
    yield events.map((event) => csvLine(CSV_COLUMNS.map((column) => event[column]))).join("");
  }
}

async function* toJson({ batches, ...about }: AuditExport) {
  yield `{"export":${JSON.stringify(about)},"events":[`;
  let separator = "\n";
  for await (const events of batches) {
    for (const event of events) {
      yield separator + JSON.stringify(event);
      separator = ",\n";
    }
  }
  yield "\n]}\n";
}

/** Reads the next piece only when the client is ready for it. A failure breaks the download off visibly. */
function streamOf(pieces: AsyncGenerator<string>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await pieces.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(value));
    },
    async cancel() {
      await pieces.return(undefined);
    },
  });
}

export function exportFile(format: "json" | "csv", data: AuditExport) {
  return {
    stream: streamOf(format === "csv" ? toCsv(data) : toJson(data)),
    headers: {
      "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json",
      "Content-Disposition": `attachment; filename="audit-log-${data.exportedAt.slice(0, 10)}.${format}"`,
      "X-Event-Count": String(data.count),
    },
  };
}
