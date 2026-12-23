import { cleanup, configure } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { forgetLinkToken } from "../src/lib/link-token";

/** Set the window's width for matchMedia. jsdom does no layout, so this decides which layout is built. */
export function setWidth(width: number) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.startsWith("(min-width") && width >= Number(/(\d+)px/.exec(query)![1]),
    addEventListener: () => {}, removeEventListener: () => {},
  }));
}

// jsdom has no modal dialogs. This keeps what the tests rely on: open, and Escape to cancel.
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute("open", "");
  this.addEventListener("keydown", (event) => { if (event.key === "Escape") this.dispatchEvent(new Event("cancel", { cancelable: true })); });
};
HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
HTMLCanvasElement.prototype.getContext = (() => null) as never;
window.scrollTo = () => {};

// The gate holds each sign-in for 1.35 s.
configure({ asyncUtilTimeout: 4000 });
beforeEach(() => setWidth(1440));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  forgetLinkToken();
});
