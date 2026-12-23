import { type AnchorStore, AnchorTampered, assertSame, parseAnchor, parseJson } from "./anchor.js";

/**
 * For production, with an append-only service you run elsewhere:
 *   POST {url}            saves the anchor in the body. 409 if that sequence is already saved.
 *   GET  {url}/{chainId}  returns the anchor with the highest sequence, or 404.
 * Both carry `Authorization: Bearer {token}`.
 */
export function createWebhookAnchorStore({ url, token, fetch = globalThis.fetch }: {
  url: string;
  token: string;
  fetch?: typeof globalThis.fetch;
}): AnchorStore {
  const call = (path: string, init: RequestInit = {}) => fetch(`${url}${path}`, {
    ...init, redirect: "error", signal: AbortSignal.timeout(5000),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });

  async function latest(chainId: string) {
    const response = await call(`/${chainId}`);
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(`The anchor service answered ${response.status}.`);
    return parseAnchor(parseJson(await response.text()), chainId);
  }

  return {
    latest,
    async append(anchor) {
      const response = await call("", { method: "POST", body: JSON.stringify(anchor) });
      if (response.ok) return;
      if (response.status !== 409) throw new Error(`The anchor service answered ${response.status}.`);
      const newest = await latest(anchor.chainId);
      if (!newest || newest.sequence < anchor.sequence) throw new AnchorTampered("The anchor service contradicts itself.");
      if (newest.sequence === anchor.sequence) assertSame(newest, anchor);
    },
  };
}
