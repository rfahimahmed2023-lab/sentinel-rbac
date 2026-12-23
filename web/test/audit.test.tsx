import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Verification } from "../src/api/types";
import { blockState, explain } from "../src/shell/verify";
import { event, fakeApi } from "./fake-api";
import { open } from "./render";

const anchor = { status: "matched", sequence: 3, anchoredAt: "2026-12-20T10:00:00Z" } as const;
const broken = (more: object) => ({ valid: false, brokenAtSequence: 2, reason: "content_changed", expectedHash: "a".repeat(64), actualHash: "b".repeat(64), anchor, ...more }) as Verification;

describe("verifying the chain", () => {
  it("does not run by itself on the audit page, and shows the result with the time it took", async () => {
    const server = fakeApi();
    const { user } = await open("/audit");
    await screen.findByText("Member removed");
    expect(server.sent("POST", "/verify")).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Verify Chain" }));
    const chain = screen.getByRole("region", { name: "Hash chain" });
    expect(await within(chain).findByRole("heading", { name: "Chain verified" })).toBeTruthy();
    expect(within(chain).getByText(/^\d+ ms$/)).toBeTruthy();
    expect(within(chain).getAllByRole("button", { name: /^Event #\d \w+, verified$/ })).toHaveLength(3);
    expect(server.sent("POST", "/verify")).toHaveLength(1);
  });

  it("names a tampered event and marks what follows as suspect", async () => {
    const server = fakeApi();
    server.on("POST /audit-events/verify", () => ({ body: broken({}) }));
    const { user } = await open("/audit");
    await user.click(await screen.findByRole("button", { name: "Verify Chain" }));
    const chain = screen.getByRole("region", { name: "Hash chain" });
    expect(await within(chain).findByRole("heading", { name: "Tampering found" })).toBeTruthy();
    expect(within(chain).getByText(/Event 2 was edited/)).toBeTruthy();
    expect(within(chain).getAllByRole("button", { name: /^Event/ }).map((block) => block.dataset.state)).toEqual(["verified", "broken", "suspect"]);
    expect(screen.getByRole("button", { name: /^Tampering found\. Open/ })).toBeTruthy();
  });

  it("moves to a break that is older than the newest events, also when the event was deleted", async () => {
    const server = fakeApi();
    server.events.splice(0, server.events.length, ...Array.from({ length: 60 }, (_, i) => event(60 - i)).filter((one) => one.sequence !== 20));
    server.on("POST /audit-events/verify", () => ({ body: broken({ brokenAtSequence: 20, reason: "event_missing" }) }));
    const { user } = await open("/audit");
    await user.click(await screen.findByRole("button", { name: "Verify Chain" }));
    const chain = within(screen.getByRole("region", { name: "Hash chain" }));
    expect((await chain.findByRole("button", { name: /^Event #21 \w+, broken$/ })).dataset.state).toBe("broken");
    expect(chain.getAllByRole("button", { name: /^Event/ })).toHaveLength(10);
    expect(chain.getByText(/where the chain broke/)).toBeTruthy();
  });

  it("does not claim more than was checked", () => {
    const valid = (status: "none" | "unavailable") => explain({ valid: true, verifiedCount: 3, headHash: "a", anchor: { status } });
    expect(valid("none")).toMatchObject({ tone: "gold", title: "Verified, not anchored" });
    expect(valid("unavailable").detail).toContain("would not show");
    expect(explain(broken({ reason: "anchor_mismatch" })).detail).toContain("there or earlier");
    // After a rewrite, even the events before the anchor cannot be trusted.
    expect([1, 2, 3].map((n) => blockState(event(n), broken({ reason: "anchor_mismatch" })))).toEqual(["suspect", "broken", "suspect"]);
    expect(blockState(event(1), broken({ reason: "anchor_untrusted", brokenAtSequence: null }))).toBe("suspect");
    expect(blockState(event(4), { valid: true, verifiedCount: 3, headHash: "a", anchor })).toBe("plain");
  });

  it("runs from the command palette", async () => {
    const server = fakeApi();
    const { user } = await open("/overview");
    await screen.findByRole("heading", { name: "Chain Verified." });
    server.calls.length = 0;
    await user.keyboard("{Control>}k{/Control}");
    await user.type(screen.getByRole("combobox", { name: "Search" }), "verify{Enter}");
    await waitFor(() => expect(server.sent("POST", "/verify")).toHaveLength(1));
    expect(screen.getByRole("heading", { name: "Audit Chain." })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Search" })).toBeNull();
  });
});

describe("the event list", () => {
  it("sends the filters to the server and the tabs filter what is loaded", async () => {
    const server = fakeApi();
    const { user } = await open("/audit");
    await screen.findByText("Member removed");
    expect(screen.queryByLabelText("Severity")).toBeNull();
    await user.click(screen.getByRole("button", { name: "More filters" }));
    await user.selectOptions(screen.getByLabelText("Severity"), "warning");
    await waitFor(() => expect(server.calls.some((call) => call.path.includes("severity=warning"))).toBe(true));
    await user.click(screen.getByRole("button", { name: "Clear severity" }));
    await user.click(screen.getByRole("button", { name: "Role Changes" }));
    const stream = within(screen.getByRole("region", { name: "Event stream" }));
    expect(stream.getAllByRole("row")).toHaveLength(2); // The heading and one event.
  });

  it("loads older pages with the server's cursor", async () => {
    const server = fakeApi();
    server.on("GET /audit-events", ({ path }) => {
      if (path.includes("cursor=9_9")) return { body: { events: [event(1, { action: "org.created" })], next: null } };
      return path.includes("limit=50") ? { body: { events: [event(2)], next: "9_9" } } : undefined;
    });
    const { user } = await open("/audit");
    await user.click(await screen.findByRole("button", { name: "Load older events" }));
    expect(await screen.findByRole("button", { name: "Company created" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load older events" })).toBeNull();
  });
});
