export type DisplayCurrency = "auto" | "divine" | "exalted" | "chaos";

export const DISPLAY_CURRENCIES: DisplayCurrency[] = ["auto", "divine", "exalted", "chaos"];

export function sanitizeDisplayCurrency(value: unknown): DisplayCurrency {
  return DISPLAY_CURRENCIES.includes(value as DisplayCurrency) ? (value as DisplayCurrency) : "auto";
}

export interface UnitValues {
  divine: number;
  exalted: number | null;
  chaos: number | null;
}

export function formatUnit(value: UnitValues, currency: DisplayCurrency = "auto"): string {
  if (currency === "divine") return `${trimNumber(value.divine)} div`;
  if (currency === "exalted") {
    if (value.exalted == null) return `${trimNumber(value.divine)} div`;
    if (value.exalted >= 1) return `${trimNumber(value.exalted)} ex`;
    return value.exalted >= 0.01 ? `${trimSmall(value.exalted)} ex` : "<0.01 ex";
  }
  if (currency === "chaos") {
    if (value.chaos == null) return `${trimNumber(value.divine)} div`;
    if (value.chaos >= 1) return `${trimNumber(value.chaos)} chaos`;
    return value.chaos >= 0.01 ? `${trimSmall(value.chaos)} chaos` : "<0.01 chaos";
  }
  if (value.divine >= 1) return `${trimNumber(value.divine)} div`;
  if (value.exalted != null && value.exalted >= 1) return `${trimNumber(value.exalted)} ex`;
  if (value.chaos != null && value.chaos >= 1) return `${trimNumber(value.chaos)} chaos`;
  if (value.exalted != null && value.exalted >= 0.01) return `${trimSmall(value.exalted)} ex`;
  if (value.chaos != null && value.chaos >= 0.01) return `${trimSmall(value.chaos)} chaos`;
  if (value.exalted != null) return "<0.01 ex";
  return `${trimNumber(value.divine)} div`;
}

export function compareValue(value: UnitValues, currency: DisplayCurrency): number {
  if (currency === "exalted" && value.exalted != null) return value.exalted;
  if (currency === "chaos" && value.chaos != null) return value.chaos;
  return value.divine;
}

function trimNumber(value: number): string {
  if (value >= 100) return value.toFixed(0);
  if (value >= 10) return value.toFixed(1);
  if (value >= 1) return value.toFixed(2).replace(/\.?0+$/, "");
  if (value >= 0.1) return value.toFixed(2);
  return value.toFixed(2);
}

function trimSmall(value: number): string {
  if (value >= 0.1) return value.toFixed(2);
  return value.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}
