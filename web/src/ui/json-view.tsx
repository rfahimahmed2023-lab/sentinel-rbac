import { visible } from "../lib/format";
import { CopyText } from "./bits";

const TOKEN = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?/g;

/** Colored JSON, built from React text nodes, so nothing in the data can become markup. */
export function JsonView({ value, label }: { value: unknown; label: string }) {
  const text = visible(JSON.stringify(value, null, 2));
  const parts = [];
  let end = 0;
  for (const match of text.matchAll(TOKEN)) {
    parts.push(text.slice(end, match.index));
    const [all, string, colon] = match;
    parts.push(<span key={match.index} className={string && colon ? "text-muted" : string ? "text-gold" : "text-ink"}>{string ?? all}</span>, colon);
    end = match.index + all.length;
  }
  parts.push(text.slice(end));
  return (
    <div className="relative rounded-card border border-line bg-canvas">
      <div className="absolute top-2 right-2"><CopyText text={JSON.stringify(value, null, 2)} label={label} /></div>
      <pre tabIndex={0} aria-label={label} className="data max-h-[60dvh] overflow-auto p-4 pr-12 leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">{parts}</pre>
    </div>
  );
}
