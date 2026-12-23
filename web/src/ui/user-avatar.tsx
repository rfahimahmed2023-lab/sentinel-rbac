/** Only a small embedded picture is ever shown. An address on another server would tell that server who is looking. */
const PICTURE = /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/;

/** FR for Fahim Ahmed Rafi: the first letter of the first and of the last name. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0]!, words.at(-1)!].map((word) => [...word][0]) : [...(words[0] ?? "?")].slice(0, 2);
  return letters.join("").toUpperCase();
}

/** The person's picture, or their initials. The name always stands beside it, so screen readers skip this. */
export function UserAvatar({ name, url, size = 36 }: { name: string; url?: string | null | undefined; size?: number }) {
  if (url && PICTURE.test(url)) {
    return <img src={url} width={size} height={size} alt="" data-testid="avatar" draggable={false} className="shrink-0 rounded-full object-cover ring-1 ring-line" style={{ width: size, height: size }} />;
  }
  return (
    <span aria-hidden data-testid="avatar" data-initials={initials(name)} style={{ width: size, height: size, fontSize: Math.max(14, Math.round(size * 0.36)) }}
      className="inline-flex shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-champagne)_20%,var(--color-panel))] font-sans leading-none font-bold tracking-[-0.01em] text-gold ring-1 ring-line before:content-[attr(data-initials)]" />
  );
}
