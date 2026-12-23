import { isIP } from "node:net";

/**
 * The caller's address. Each trusted proxy appends the address it saw to X-Forwarded-For, so with
 * N proxies the Nth entry from the right is genuine. Anything further left can be made up.
 */
export function clientIp(socketAddress: string, forwardedFor: string | undefined, trustedProxies: number): string {
  let address = socketAddress;
  if (trustedProxies > 0) {
    const entry = forwardedFor?.split(",").at(-trustedProxies)?.trim();
    if (entry && isIP(entry)) address = entry;
  }
  return address.replace(/^::ffff:(?=\d+\.)/i, "").replace(/%.*$/, "");
}
