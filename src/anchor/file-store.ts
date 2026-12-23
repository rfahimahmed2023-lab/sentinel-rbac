import { createHmac } from "node:crypto";
import { mkdir, open, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { type AnchorStore, AnchorTampered, assertSame, parseAnchor, parseJson, type SignedAnchor } from "./anchor.js";

/**
 * For development and tests. One line per anchor, each with a signature that also covers the line
 * before it, so an edited, moved or removed line is noticed. Lines cut off the end are not: only
 * storage that refuses deletion can prevent that. One process at a time may write.
 */
export function createFileAnchorStore({ path, key }: { path: string; key: Uint8Array }): AnchorStore {
  let last: Promise<unknown> = Promise.resolve();

  const seal = (previous: string, json: string) =>
    createHmac("sha256", key).update(JSON.stringify(["sentinel-anchor-file-v1", previous, json])).digest("hex");

  async function read() {
    const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    let previous = "";
    const anchors = text.split("\n").slice(0, -1).map((line, i) => {
      const [mark, json] = [line.slice(0, 64), line.slice(65)];
      if (seal(previous, json) !== mark) throw new AnchorTampered(`Line ${i + 1} of the anchor file was changed.`);
      previous = mark;
      return parseAnchor(parseJson(json));
    });
    if (text && !text.endsWith("\n")) throw new AnchorTampered("The anchor file ends in the middle of a line.");
    return { anchors, previous };
  }

  async function write(anchor: SignedAnchor) {
    const { anchors, previous } = await read();
    const existing = anchors.find((a) => a.chainId === anchor.chainId && a.sequence === anchor.sequence);
    if (existing) return assertSame(existing, anchor);
    const json = JSON.stringify(anchor);
    await mkdir(dirname(path), { recursive: true });
    const file = await open(path, "a", 0o600);
    try {
      await file.appendFile(`${seal(previous, json)} ${json}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
  }

  /** Reads and writes take turns, so a read never sees half a line. */
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = last.then(work);
    last = result.catch(() => {});
    return result;
  }

  return {
    append: (anchor) => inTurn(() => write(anchor)),
    latest: (chainId) => inTurn(async () =>
      (await read()).anchors.filter((a) => a.chainId === chainId).sort((a, b) => b.sequence - a.sequence)[0]),
  };
}
