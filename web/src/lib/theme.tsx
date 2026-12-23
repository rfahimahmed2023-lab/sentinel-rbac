import { createContext, type ReactNode, useContext, useLayoutEffect, useState } from "react";
import { useLocation } from "react-router";

export type Theme = "light" | "dark";

const KEY = "heimdall.theme"; // A display preference, like the 2D view.
const CANVAS: Record<Theme, string> = { light: "#F7F5F0", dark: "#09080C" };
const OPEN = /^\/(login|register|forgot-password|reset-password|verify-email|invitation|accept-invite)?\/?$/;

/** Light for the pages outside, dark for the dashboard, until the person picks one for everything. The same rule as public/theme.js. */
export const themeFor = (chosen: string | null, pathname: string): Theme =>
  chosen === "light" || chosen === "dark" ? chosen : OPEN.test(pathname) ? "light" : "dark";

const ThemeContext = createContext<{ theme: Theme; toggle: () => void }>({ theme: "light", toggle: () => {} });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [chosen, setChosen] = useState(() => localStorage.getItem(KEY));
  const theme = themeFor(chosen, pathname);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector("meta[name=theme-color]")?.setAttribute("content", CANVAS[theme]);
  }, [theme]);
  function toggle() {
    const next = theme === "light" ? "dark" : "light";
    localStorage.setItem(KEY, next);
    setChosen(next);
  }
  return <ThemeContext value={{ theme, toggle }}>{children}</ThemeContext>;
}

export const useTheme = () => useContext(ThemeContext);
