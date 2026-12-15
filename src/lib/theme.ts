import { useSyncExternalStore } from "react";

/**
 * Light or dark. Dark is the default; a choice is kept on this device only.
 * index.html sets the attribute before the first paint with the same key and default,
 * so the page never flashes the other theme while the app loads.
 */
export type Theme = "dark" | "light";

const KEY = "hayyak-theme";
/** The browser bar colour of each theme (the page background). */
const BAR: Record<Theme, string> = { dark: "#0e1513", light: "#f5f7f6" };

function stored(): Theme {
  try {
    return localStorage.getItem(KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

function apply(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", BAR[theme]);
}

let current: Theme = stored();
apply(current);
const listeners = new Set<() => void>();

export function setTheme(theme: Theme) {
  current = theme;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // private browsing: the choice lasts until the page closes
  }
  apply(theme);
  listeners.forEach((l) => l());
}

export function toggleTheme() {
  setTheme(current === "dark" ? "light" : "dark");
}

function subscribe(l: () => void) {
  listeners.add(l);
  // another tab changed it
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY) return;
    current = stored();
    apply(current);
    l();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener("storage", onStorage);
  };
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, () => current);
}
