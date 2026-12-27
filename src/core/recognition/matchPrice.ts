import { compareValue, DisplayCurrency, formatUnit, UnitValues } from "../prices/displayCurrency.js";
import { PriceLine } from "../prices/types.js";
import { normalizeName } from "./parseReward.js";

export interface PriceMatch {
  line: PriceLine | null;
  lines: PriceLine[];
  score: number;
  kind: "exact" | "fuzzy" | "range" | "none";
}

export function matchPriceName(query: string, lines: PriceLine[]): PriceMatch {
  const needle = normalizeName(query);
  if (!needle || lines.length === 0) return { line: null, lines: [], score: 0, kind: "none" };

  if (needle.startsWith("uncut spirit") && !/\blevel\b/.test(needle) && similarity(needle, "uncut spirit gem") >= 0.78) {
    const variants = lines.filter((line) => normalizeName(line.name).startsWith("uncut spirit gem level"));
    if (variants.length) return { line: null, lines: variants, score: 1, kind: "range" };
  }

  const indexed = lines.map((line) => ({ line, key: normalizeName(line.name) }));
  const exact = indexed.filter((entry) => entry.key === needle);
  if (exact.length === 1) return { line: exact[0].line, lines: [exact[0].line], score: 1, kind: "exact" };
  if (exact.length > 1) {
    const priced = exact.map((entry) => entry.line).filter((line) => line.primaryValue != null || line.divineValue != null);
    if (priced.length === 1) return { line: priced[0], lines: priced, score: 1, kind: "exact" };
    return { line: null, lines: exact.map((entry) => entry.line), score: 1, kind: "range" };
  }

  let best: { line: PriceLine; score: number } | null = null;
  let second = 0;
  for (const entry of indexed) {
    if (!entry.key) continue;
    const score = similarity(needle, entry.key);
    if (!best || score > best.score) {
      second = best?.score ?? 0;
      best = { line: entry.line, score };
    } else if (score > second) {
      second = score;
    }
  }

  if (!best || best.score < 0.84) return { line: null, lines: [], score: best?.score ?? 0, kind: "none" };
  const lengthGap = Math.abs(needle.length - normalizeName(best.line.name).length);
  if (lengthGap > Math.max(3, Math.round(needle.length * 0.28)) && best.score < 0.93) {
    return { line: null, lines: [], score: best.score, kind: "none" };
  }
  if (best.score < 0.92 && best.score - second < 0.04) {
    return { line: null, lines: [], score: best.score, kind: "none" };
  }
  return { line: best.line, lines: [best.line], score: best.score, kind: "fuzzy" };
}

export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const distance = levenshtein(a, b);
  return 1 - distance / Math.max(a.length, b.length, 1);
}

function levenshtein(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const prev = new Array<number>(cols);
  const curr = new Array<number>(cols);
  for (let j = 0; j < cols; j++) prev[j] = j;
  for (let i = 1; i < rows; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j < cols; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j < cols; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

export interface FormattedPrice {
  text: string;
  detail: string | null;
}

export function formatMatchedPrice(
  match: PriceMatch,
  quantity: number,
  currency: DisplayCurrency = "auto",
): FormattedPrice | null {
  if (match.kind === "none") return null;
  if (match.kind === "range") {
    const values = match.lines
      .map((line) => unitValues(line))
      .filter((value): value is UnitValues => value != null);
    if (!values.length) return { text: "?", detail: "level varies" };
    const totals = values.map((value) => scale(value, quantity));
    const low = totals.reduce((best, value) => (compareValue(value, currency) < compareValue(best, currency) ? value : best));
    const high = totals.reduce((best, value) => (compareValue(value, currency) > compareValue(best, currency) ? value : best));
    return {
      text: `${formatUnit(low, currency)} – ${formatUnit(high, currency)}`,
      detail: "level not shown",
    };
  }
  if (!match.line) return null;
  const unit = unitValues(match.line);
  if (!unit) return { text: "?", detail: null };
  const total = scale(unit, quantity);
  return {
    text: formatUnit(total, currency),
    detail: quantity > 1 ? `${quantity}× ${formatUnit(unit, currency)}` : null,
  };
}

function unitValues(line: PriceLine): UnitValues | null {
  const divine = line.divineValue ?? (line.primaryCurrency === "divine" ? line.primaryValue : null);
  if (divine == null || !Number.isFinite(divine)) return null;
  return {
    divine,
    exalted: line.exaltedValue,
    chaos: line.chaosValue,
  };
}

function scale(value: UnitValues, quantity: number): UnitValues {
  return {
    divine: value.divine * quantity,
    exalted: value.exalted == null ? null : value.exalted * quantity,
    chaos: value.chaos == null ? null : value.chaos * quantity,
  };
}

