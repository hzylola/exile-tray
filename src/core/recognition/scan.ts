import { DisplayCurrency } from "../prices/displayCurrency.js";
import { PriceLine } from "../prices/types.js";
import { cropRaster, decodeImage, prepareDarkOcrImage, prepareOcrImage, Raster, Rect } from "./image.js";
import { formatMatchedPrice, matchPriceName } from "./matchPrice.js";
import { createTesseractEngine, OcrEngine } from "./ocr.js";
import { detectRuneshapePanelDetailed, expectedPanelRect, findRewardBands, PanelDetection } from "./panel.js";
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
  failureStage: string | null;
  detectionMethod: string | null;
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
  const ocr = options.ocr ?? createTesseractEngine();
  const detected = detectRuneshapePanelDetailed(image);
  let detection = detected.detection;
  let failureStage = detected.detection ? null : detected.stage;
  if (detection?.method === "expected") {
    const headerText = await readHeader(ocr, image, detection.header);
    if (!headerLooksLikeRuneshape(headerText)) {
      detection = null;
      failureStage = "expected-header";
    }
  }
  if (!detection) {
    const fallback = await detectByHeaderOcr(image, ocr);
    if (fallback) detection = fallback;
  }
  if (!detection) {
    return emptyResult(image, started, "Runeshape panel not found", failureStage ?? "not-found");
  }

  const headerText = await readHeader(ocr, image, detection.header);
  const headerVerified = headerLooksLikeRuneshape(headerText) || detection.headerScore >= 0.28;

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
    failureStage: null,
    detectionMethod: detection.method,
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
  const padded = cropRaster(image, padTextBox(image, textBox, 3));
  const seen: string[] = [];
  const consider = async (raster: Raster, prepared: boolean, dark: boolean): Promise<string | null> => {
    const source = dark ? prepareDarkOcrImage(raster, 72) : prepared ? prepareOcrImage(raster, 68) : raster;
    const text = (await ocr.recognize(source, "7")).replace(/\s+/g, " ").trim();
    if (text) seen.push(text);
    return rewardTextIsComplete(text, prices) ? text : null;
  };

  // Dark home captures lose the reward line in the fixed contrast stretch.
  // Read the padded crop directly first, then fall back to the earlier office path.
  if (cropMedian(crop) < 150) {
    const direct = await consider(padded, false, false);
    if (direct) return direct;
    const stretched = await consider(padded, false, true);
    if (stretched) return stretched;
  }

  const prepared = await consider(crop, true, false);
  if (prepared) return prepared;
  // A taller crop keeps the quantity digit when the capture was resized.
  const paddedPlain = await consider(padded, false, false);
  if (paddedPlain) return paddedPlain;
  const mildText = (await ocr.recognize(prepareOcrImage(crop, 84), "7")).replace(/\s+/g, " ").trim();
  if (mildText) seen.push(mildText);
  if (rewardTextIsComplete(mildText, prices)) return mildText;
  const plain = await consider(crop, false, false);
  if (plain) return plain;
  const stretched = await consider(padded, false, true);
  if (stretched) return stretched;
  return seen.find((text) => rewardTextIsUseful(text, prices)) || seen.find(Boolean) || "";
}

function padTextBox(image: Raster, box: Rect, pad: number): Rect {
  const y = Math.max(0, box.y - pad);
  const bottom = Math.min(image.height, box.y + box.height + pad);
  return { x: box.x, y, width: box.width, height: Math.max(1, bottom - y) };
}

function cropMedian(crop: Raster): number {
  const values: number[] = [];
  for (let i = 0; i < crop.data.length; i += 16) {
    values.push((crop.data[i] + crop.data[i + 1] + crop.data[i + 2]) / 3);
  }
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)] ?? 0;
}

function rewardTextIsUseful(raw: string, prices: PriceLine[]): boolean {
  const parsed = parseRewardLine(raw);
  if (!parsed.cleaned) return false;
  if (!parsed.tradeable) return parsed.skipReason === "non-tradeable";
  return matchPriceName(parsed.name, prices).kind !== "none";
}

function rewardTextIsComplete(raw: string, prices: PriceLine[]): boolean {
  if (!rewardTextIsUseful(raw, prices)) return false;
  const parsed = parseRewardLine(raw);
  if (!parsed.tradeable) return true;
  if (/uncut spirit/i.test(parsed.name)) return true;
  return /(?:^|[^A-Za-z0-9])(?:[0-9]{1,2}|[Il])\s*[xX×]/.test(raw);
}

async function readHeader(ocr: OcrEngine, image: Raster, header: Rect): Promise<string> {
  const headerCrop = cropRaster(image, header);
  const headerAttempts = [
    await ocr.recognize(headerCrop, "11"),
    await ocr.recognize(headerCrop, "7"),
  ];
  const matched = headerAttempts.map((text) => text.replace(/\s+/g, " ").trim()).find((text) => headerLooksLikeRuneshape(text));
  if (matched) return matched;
  const prepared = (await ocr.recognize(prepareOcrImage(headerCrop, 56), "7")).replace(/\s+/g, " ").trim();
  if (headerLooksLikeRuneshape(prepared)) return prepared;
  const stretched = (await ocr.recognize(prepareDarkOcrImage(headerCrop, 56), "11")).replace(/\s+/g, " ").trim();
  if (headerLooksLikeRuneshape(stretched)) return stretched;
  return headerAttempts.map((text) => text.replace(/\s+/g, " ").trim()).find(Boolean) || prepared || stretched;
}

async function detectByHeaderOcr(image: Raster, ocr: OcrEngine): Promise<PanelDetection | null> {
  const panel = expectedPanelRect(image);
  const header: Rect = {
    x: panel.x + Math.round(panel.width * 0.08),
    y: panel.y + Math.round(image.height * 0.008),
    width: Math.round(panel.width * 0.84),
    height: Math.max(12, Math.round(image.height * 0.055)),
  };
  const headerText = await readHeader(ocr, image, header);
  if (!headerLooksLikeRuneshape(headerText)) return null;
  const rows = findRewardBands(image, panel);
  if (!rows.length) return null;
  return { panel, header, rows, headerScore: 0.3, method: "expected" };
}

function emptyResult(image: Raster, started: number, status: string, failureStage: string): ScanResult {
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
    failureStage,
    detectionMethod: null,
  };
}

export function detectionSummary(detection: PanelDetection | null): string {
  if (!detection) return "not found";
  return `${detection.rows.length} rows`;
}
