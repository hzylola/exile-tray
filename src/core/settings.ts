import { DEFAULT_HOTKEY, validateHotkey } from "./hotkey.js";
import { DisplayCurrency, sanitizeDisplayCurrency } from "./prices/displayCurrency.js";
import { DEFAULT_PRICE_REFRESH_HOURS, sanitizeRefreshHours } from "./prices/refreshPolicy.js";

export interface AppSettings {
  checkerPathPoe1: string;
  checkerPathPoe2: string;
  startWithWindows: boolean;
  hotkey: string;
  ninjaBaseUrl: string;
  contact: string;
  refreshMinutes: number;
  overlayTimeoutSeconds: number;
  priceRefreshHours: number;
  leaguePoe1: string;
  leaguePoe2: string;
  displayCurrency: DisplayCurrency;
}

export const DEFAULT_SETTINGS: AppSettings = {
  checkerPathPoe1: "",
  checkerPathPoe2: "",
  startWithWindows: false,
  hotkey: DEFAULT_HOTKEY,
  ninjaBaseUrl: "https://poe.ninja",
  contact: "",
  refreshMinutes: 20,
  overlayTimeoutSeconds: 12,
  priceRefreshHours: DEFAULT_PRICE_REFRESH_HOURS,
  leaguePoe1: "",
  leaguePoe2: "",
  displayCurrency: "ecd",
};

export function migrateLoadedSettings(raw: unknown): { settings: AppSettings; persist: boolean } {
  const input = raw && typeof raw === "object" ? raw as Partial<AppSettings> & { displayCurrencyMigrated?: boolean } : {};
  const settings = sanitizeSettings(input);
  if (input.displayCurrencyMigrated) return { settings, persist: false };
  if (input.displayCurrency == null || input.displayCurrency === "auto") {
    return { settings: { ...settings, displayCurrency: "ecd" }, persist: true };
  }
  return { settings, persist: true };
}

export function normalizeBaseUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  return trimmed || DEFAULT_SETTINGS.ninjaBaseUrl;
}

export function sanitizeSettings(input: Partial<AppSettings> | null | undefined): AppSettings {
  const merged: AppSettings = { ...DEFAULT_SETTINGS, ...(input ?? {}) };
  const checked = validateHotkey(String(merged.hotkey ?? ""));
  const hotkey = checked.ok && checked.hotkey ? checked.hotkey : DEFAULT_HOTKEY;
  const refresh = Number(merged.refreshMinutes);
  const timeout = Number(merged.overlayTimeoutSeconds);
  return {
    checkerPathPoe1: String(merged.checkerPathPoe1 ?? "").trim(),
    checkerPathPoe2: String(merged.checkerPathPoe2 ?? "").trim(),
    startWithWindows: Boolean(merged.startWithWindows),
    hotkey,
    ninjaBaseUrl: normalizeBaseUrl(String(merged.ninjaBaseUrl ?? "")),
    contact: String(merged.contact ?? "").trim(),
    refreshMinutes: Number.isFinite(refresh) ? Math.min(180, Math.max(15, Math.round(refresh))) : 20,
    overlayTimeoutSeconds: Number.isFinite(timeout) ? Math.min(60, Math.max(3, Math.round(timeout))) : 12,
    priceRefreshHours: sanitizeRefreshHours(merged.priceRefreshHours),
    leaguePoe1: String(merged.leaguePoe1 ?? "").trim(),
    leaguePoe2: String(merged.leaguePoe2 ?? "").trim(),
    displayCurrency: sanitizeDisplayCurrency(merged.displayCurrency),
  };
}

export function userAgent(version: string, contact: string): string {
  const who = contact.trim() || "local-user";
  return `ExileTray/${version} (personal desktop price cache; contact: ${who})`;
}
