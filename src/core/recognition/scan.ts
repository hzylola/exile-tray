import { DisplayCurrency } from "../prices/displayCurrency.js";
import { PriceLine } from "../prices/types.js";
import { cropRaster, decodeImage, prepareOcrImage, Raster, Rect } from "./image.js";
import { formatMatchedPrice, matchPriceName } from "./matchPrice.js";
import { createTesseractEngine, OcrEngine } from "./ocr.js";
import { detectRuneshapePanel, PanelDetection } from "./panel.js";
import { headerLooksLikeRuneshape, parseRewardLine } from "./parseReward.js";

export interface ScanBadge {
  name: string;
  quantity: number;
  priceText: string;
  detail: string | null;
  box: Rect;
  anchor: { x: number; y: number };
}

export interface ScanRow {
  raw: string;
  cleaned: string;
  quantity: number;
  name: string;
  tradeable: boolean;
  matchedName: string | null;
  priceText: string | null;
  detail: string | null;
  box: Rect;
  textBox: Rect;
}

export interface ScanResult {
  found: boolean;
  status: string | null;
  headerText: string;
  headerVerified: boolean;
  panel: Rect | null;
  rows: ScanRow[];
  badges: ScanBadge[];
  elapsedMs: number;
  imageWidth: number;
  imageHeight: number;
}

export interface ScanOptions {
  prices: PriceLine[];
  ocr?: OcrEngine;
  displayCurrency?: DisplayCurrency;
}

/**
 * Local reward scan. This function only reads the supplied image and the
 * already-cached price lines. It does not download prices.
 */
export async function scanRuneshapeImage(bytes: Buffer, options: ScanOptions): Promise<ScanResult> {
  const started = Date.now();
  const image = decodeImage(bytes);
  const detection = detectRuneshapePanel(image);
  if (!detection) {
    return emptyResult(image, started, "Runeshape panel not found");
  }

  const ocr = options.ocr ?? createTesseractEngine();
  const headerCrop = cropRaster(image, detection.header);
  const headerAttempts = [
    await ocr.recognize(headerCrop, "11"),
    await ocr.recognize(headerCrop, "7"),
  ];
  const headerText = headerAttempts.map((text) => text.replace(/\s+/g, " ").trim()).find((text) => headerLooksLikeRuneshape(text))
    ?? headerAttempts.map((text) => text.replace(/\s+/g, " ").trim()).find(Boolean)
    ?? "";
  const headerVerified = headerLooksLikeRuneshape(headerText) || detection.headerScore >= 0.35;

  const rows: ScanRow[] = [];
  const badges: ScanBadge[] = [];

  for (const band of detection.rows) {
    const raw = await readRewardText(ocr, image, band.textBox, options.prices);
    const parsed = parseRewardLine(raw);
    const row: ScanRow = {
      raw,
      cleaned: parsed.cleaned,
      quantity: parsed.quantity,
      name: parsed.name,
      tradeable: parsed.tradeable,
      matchedName: null,
      priceText: null,
      detail: null,
      box: band.box,
      textBox: band.textBox,
    };

    if (parsed.tradeable) {
      const match = matchPriceName(parsed.name, options.prices);
      const formatted = formatMatchedPrice(match, parsed.quantity, options.displayCurrency ?? "auto");
      if (formatted && match.kind !== "none") {
        row.matchedName = match.line?.name ?? (match.kind === "range" ? "Uncut Spirit Gem" : null);
        row.priceText = formatted.text;
        row.detail = formatted.detail;
        badges.push({
          name: row.matchedName ?? parsed.name,
          quantity: parsed.quantity,
          priceText: formatted.text,
          detail: formatted.detail,
          box: band.box,
          anchor: {
            x: detection.panel.x + detection.panel.width + Math.round(image.height * 0.012),
            y: band.textBox.y + Math.round(band.textBox.height / 2),
          },
        });
      }
    }
    rows.push(row);
  }

  return {
    found: true,
    status: badges.length ? null : "No priced rewards on this panel",
    headerText,
    headerVerified,
    panel: detection.panel,
    rows,
    badges,
    elapsedMs: Date.now() - started,
    imageWidth: image.width,
    imageHeight: image.height,
  };
}

export function scanUsesNetwork(): false {
  return false;
}

async function readRewardText(
  ocr: OcrEngine,
  image: Raster,
  textBox: Rect,
  prices: PriceLine[],
): Promise<string> {
  const crop = cropRaster(image, textBox);
  const prepared = (await ocr.recognize(prepareOcrImage(crop, 68), "7")).replace(/\s+/g, " ").trim();
  if (rewardTextIsUseful(prepared, prices)) return prepared;
  const mild = (await ocr.recognize(prepareOcrImage(crop, 84), "7")).replace(/\s+/g, " ").trim();
  if (rewardTextIsUseful(mild, prices)) return mild;
  const plain = (await ocr.recognize(crop, "7")).replace(/\s+/g, " ").trim();
  return rewardTextIsUseful(plain, prices) ? plain : prepared || mild || plain;
}

function rewardTextIsUseful(raw: string, prices: PriceLine[]): boolean {
  const parsed = parseRewardLine(raw);
  if (!parsed.cleaned) return false;
  if (!parsed.tradeable) return parsed.skipReason === "non-tradeable";
  return matchPriceName(parsed.name, prices).kind !== "none";
}

function emptyResult(image: Raster, started: number, status: string): ScanResult {
  return {
    found: false,
    status,
    headerText: "",
    headerVerified: false,
    panel: null,
    rows: [],
    badges: [],
    elapsedMs: Date.now() - started,
    imageWidth: image.width,
    imageHeight: image.height,
  };
}

export function detectionSummary(detection: PanelDetection | null): string {
  if (!detection) return "not found";
  return `${detection.rows.length} rows`;
}
