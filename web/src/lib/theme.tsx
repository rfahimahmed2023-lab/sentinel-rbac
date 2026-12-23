import { createContext, type ReactNode, useContext, useLayoutEffect, useState } from "react";

export type Theme = "light" | "dark";

const KEY = "heimdall.theme"; // A display preference. Nothing about the session is ever stored.
const CANVAS: Record<Theme, string> = { light: "#F5F2EB", dark: "#09080C" };

/** Light, until the person picks dark. The same rule as public/theme.js. */
export const themeFor = (chosen: string | null): Theme => (chosen === "dark" ? "dark" : "light");

const ThemeContext = createContext<{ theme: Theme; toggle: () => void }>({ theme: "light", toggle: () => {} });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [chosen, setChosen] = useState(() => localStorage.getItem(KEY));
  const theme = themeFor(chosen);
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
