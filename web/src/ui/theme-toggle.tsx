import { Moon, Sun } from "lucide-react";
import { useTheme } from "../lib/theme";
import { IconButton } from "./button";

export function ThemeToggle({ className }: { className?: string }) {
  const { theme, toggle } = useTheme();
  const Icon = theme === "light" ? Moon : Sun;
  return <IconButton label={theme === "light" ? "Switch to dark theme" : "Switch to light theme"} onClick={toggle} {...(className && { className })}><Icon className="size-[18px]" aria-hidden /></IconButton>;
}
