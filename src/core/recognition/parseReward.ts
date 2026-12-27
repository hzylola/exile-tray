export interface ParsedReward {
  raw: string;
  cleaned: string;
  quantity: number;
  name: string;
  tradeable: boolean;
  skipReason: string | null;
}

const NON_TRADEABLE = [
  /^skill\s*level\s*\d+/i,
  /^support\s*:/i,
  /^skill\s*:/i,
  /^verisium\s*pile\b/i,
];

export function cleanOcrText(raw: string): string {
  let text = raw
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  text = text.replace(/^[^A-Za-z0-9]+/, "");
  text = text.replace(/[^A-Za-z0-9)'%]+$/g, "");
  // Tesseract often reads the O in "2x Orb" as a zero.
  text = text.replace(/([0-9Il]\s*[xX×])\s*0(?=rb\b)/gi, "$1 O");
  return text.replace(/\s+/g, " ").trim();
}

export function parseRewardLine(raw: string): ParsedReward {
  const cleaned = cleanOcrText(raw);
  const haystack = `${raw} ${cleaned}`;
  if (!cleaned) {
    return { raw, cleaned, quantity: 1, name: "", tradeable: false, skipReason: "empty" };
  }

  if (isNonTradeable(haystack)) {
    return { raw, cleaned, quantity: 1, name: cleaned, tradeable: false, skipReason: "non-tradeable" };
  }

  const quantityMatch = matchQuantity(cleaned) ?? matchQuantity(raw);
  const quantityToken = quantityMatch?.[1] ?? "";
  const quantity = quantityToken === "I" || quantityToken === "l" ? 1 : quantityMatch ? Math.max(1, Number(quantityToken)) : 1;
  let name = (quantityMatch ? quantityMatch[2] : cleaned).replace(/^x\s+/i, "").replace(/^[^A-Za-z]+/, "").replace(/[^A-Za-z' ]+$/g, "").trim();
  name = name.replace(/\s+[A-Za-z]{1,2}$/g, (tail, offset, whole) => {
    const before = whole.slice(0, offset);
    return /\b(orb|gem|prism|bauble|saga|pile)$/i.test(before) ? "" : tail;
  }).trim();
  if (!name || name.length < 3) {
    return { raw, cleaned, quantity, name, tradeable: false, skipReason: "empty" };
  }
  return {
    raw,
    cleaned: quantityMatch ? `${quantity}x ${name}` : name,
    quantity: Number.isFinite(quantity) ? quantity : 1,
    name,
    tradeable: true,
    skipReason: null,
  };
}

function matchQuantity(text: string): RegExpMatchArray | null {
  return text.match(/(?:^|[^A-Za-z0-9])([0-9]{1,2}|[Il])\s*[xX×][\s.]*([A-Za-z][A-Za-z' .\-]{2,})/)
    ?? text.match(/(?:^|[^A-Za-z0-9])([0-9]{1,2})([A-Z][A-Za-z' .\-]{3,})/);
}

function isNonTradeable(text: string): boolean {
  if (NON_TRADEABLE.some((pattern) => pattern.test(text))) return true;
  return /(skill|skil|ski)\s*(level|lever|leve|vevet)\s*\d+/i.test(text)
    || /\bsupport\s*:/i.test(text)
    || /\bskill\s*:/i.test(text)
    || /verisium\s*pi/i.test(text);
}

export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[\u2018\u2019']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b([a-z])\1+\b/g, "$1")
    .trim()
    .replace(/\s+/g, " ");
}

export function headerLooksLikeRuneshape(text: string): boolean {
  const normalized = normalizeName(text);
  if (!normalized) return false;
  if (normalized.includes("runeshape") || normalized.includes("combination") || normalized.includes("combina") || normalized.includes("runeshope")) {
    return true;
  }
  const target = "runeshape combinations";
  const distance = levenshteinHeader(normalized, target);
  return 1 - distance / Math.max(normalized.length, target.length) >= 0.62;
}

function levenshteinHeader(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const nextDiagonal = prev[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diagonal + cost);
      diagonal = nextDiagonal;
    }
  }
  return prev[b.length];
}
