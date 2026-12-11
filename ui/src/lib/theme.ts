import type { ThemePreference } from "../types/lead";

const STORAGE_KEY = "color-scheme";

function getMetaElement(): HTMLMetaElement | null {
  return document.querySelector('meta[name="color-scheme"]');
}

export function getSystemScheme(): "light" | "dark" {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function getStoredThemePreference(): ThemePreference {
  try {
    const val = localStorage.getItem(STORAGE_KEY);
    if (val === "light" || val === "dark") return val;
  } catch {
    // Ignore storage read failure
  }
  return "system";
}

export function getResolvedScheme(pref: ThemePreference = getStoredThemePreference()): "light" | "dark" {
  if (pref === "light" || pref === "dark") return pref;
  return getSystemScheme();
}

export function applyThemePreference(pref: ThemePreference): void {
  const meta = getMetaElement();
  if (pref === "system") {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage write failure
    }
    if (meta) meta.content = "light dark";
  } else {
    try {
      localStorage.setItem(STORAGE_KEY, pref);
    } catch {
      // Ignore storage write failure
    }
    if (meta) meta.content = pref;
  }
}

export function toggleTwoStateTheme(): ThemePreference {
  const currentRendered = getResolvedScheme();
  const target: "light" | "dark" = currentRendered === "dark" ? "light" : "dark";
  const systemNow = getSystemScheme();

  const nextPref: ThemePreference = target === systemNow ? "system" : target;
  applyThemePreference(nextPref);
  return nextPref;
}
