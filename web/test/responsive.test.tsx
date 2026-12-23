import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { fakeApi } from "./fake-api";
import { open } from "./render";
import { setWidth } from "./setup";

describe.each([360, 375, 430])("a %i px phone", (width) => {
  it("gets cards in place of tables, and the navigation in a drawer", async () => {
    setWidth(width);
    fakeApi();
    const { user } = await open("/team");
    const list = await screen.findByRole("list", { name: "Members" });
    expect(within(list).getByText("Max Member")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open navigation" }));
    await user.click(within(screen.getByRole("dialog", { name: "Navigation" })).getByRole("link", { name: "Audit Logs & 3D Chain" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByRole("list", { name: "Events" })).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

it.each([[768, false], [1024, false], [1280, true], [2560, true]])("at %i px shows tables, and a full sidebar: %s", async (width, full) => {
  setWidth(width);
  fakeApi();
  await open("/team");
  expect(await screen.findByRole("table")).toBeTruthy();
  const link = within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Overview" });
  expect(link.textContent).toBe(full ? "Overview" : ""); // The narrow rail shows icons, and still names them.
});

it("draws the chain flat, with usable buttons, when 3D is not possible", async () => {
  fakeApi();
  const { user } = await open("/audit");
  await user.click(await screen.findByRole("button", { name: /^Event #2 \w+, not checked$/ }));
  expect(screen.getByRole("dialog", { name: "Event 2" })).toBeTruthy();
});

it("follows the system's reduced-motion setting", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), addEventListener: () => {}, removeEventListener: () => {} }));
  fakeApi({ signedIn: false });
  await open("/login");
  expect(document.documentElement.dataset.motion).toBe("reduced");
});
