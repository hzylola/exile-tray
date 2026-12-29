import { cropRaster, decodeImage, Raster, resizeBilinear } from "./recognition/image.js";
import { detectRuneshapePanelDetailed } from "./recognition/panel.js";
import { findLogbookTooltip } from "./recognition/logbook.js";

export type RouteKind = "expedition" | "altars" | "logbook" | "none";

export interface RouteDecision {
  kind: RouteKind;
  atlas: boolean;
  elapsedMs: number;
  reason: string;
}

const CLASSIFY_WIDTH = 640;

/** Cheap signature check used by the automatic watcher and the hotkey router. */
export function classifyRaster(image: Raster): RouteDecision {
  const started = Date.now();
  const small = image.width > CLASSIFY_WIDTH
    ? resizeBilinear(image, CLASSIFY_WIDTH, Math.max(1, Math.round(image.height * CLASSIFY_WIDTH / image.width)))
    : image;
  const decision = classifyView(small);
  // Two 16:9 monitors side by side make a frame wider than 3:1. The game sits
  // on one monitor, so a miss on the combined view is retried on each half.
  if (decision.kind === "none" && small.width / Math.max(1, small.height) >= 3) {
    const half = Math.floor(small.width / 2);
    const left = classifyView(cropRaster(small, { x: 0, y: 0, width: half, height: small.height }));
    if (left.kind !== "none") return { ...left, elapsedMs: Date.now() - started };
    const right = classifyView(cropRaster(small, { x: half, y: 0, width: small.width - half, height: small.height }));
    if (right.kind !== "none") return { ...right, elapsedMs: Date.now() - started };
  }
  return { ...decision, elapsedMs: Date.now() - started };
}

function classifyView(small: Raster): RouteDecision {
  const atlas = atlasWorldPresent(small);
  if (atlas) {
    const tooltip = findLogbookTooltip(small);
    return {
      kind: tooltip ? "logbook" : "none",
      atlas: true,
      elapsedMs: 0,
      reason: tooltip ? "Uncharted Waters tooltip" : "Atlas is open without an Uncharted Waters tooltip",
    };
  }
  if (detectRuneshapePanelDetailed(small).detection?.method === "geometry") {
    return { kind: "expedition", atlas: false, elapsedMs: 0, reason: "Runeshape panel" };
  }
  if (ritualSignature(small)) {
    return { kind: "altars", atlas: false, elapsedMs: 0, reason: "Ritual Favours window" };
  }
  const tooltip = findLogbookTooltip(small);
  if (tooltip) {
    return { kind: "logbook", atlas: false, elapsedMs: 0, reason: "Uncharted Waters tooltip" };
  }
  return { kind: "none", atlas: false, elapsedMs: 0, reason: "No Expedition, Ritual, or Logbook window" };
}

export function classifyImageBytes(bytes: Buffer): RouteDecision {
  return classifyRaster(decodeImage(bytes));
}

/** Atlas WORLD header: a short gold caption in the top band of the game view. */
export function atlasWorldPresent(image: Raster): boolean {
  const top = Math.max(8, Math.round(image.height * 0.045));
  const minSpan = Math.max(8, Math.round(image.width * 0.012));
  const maxSpan = Math.max(minSpan + 6, Math.round(image.width * 0.045));
  for (let y = 1; y < top; y++) {
    let start = -1;
    let prev = -2;
    let count = 0;
    const close = (end: number) => {
      const span = end - start;
      if (count >= 8 && span >= minSpan && span <= maxSpan) return true;
      return false;
    };
    for (let x = 0; x < image.width; x++) {
      const i = (y * image.width + x) * 4;
      const r = image.data[i];
      const g = image.data[i + 1];
      const b = image.data[i + 2];
      const gold = r > 150 && g > 110 && b < 100 && r > b + 40;
      if (!gold) continue;
      if (start < 0 || x - prev > 4) {
        if (start >= 0 && close(prev)) return true;
        start = x;
        count = 1;
      } else {
        count += 1;
      }
      prev = x;
    }
    if (start >= 0 && close(prev)) return true;
  }
  // A logbook tooltip can cover most of WORLD and leave only a short gold
  // fragment. That fragment stays inside a narrow top-band cluster.
  return partialWorldCaption(image, top);
}

function partialWorldCaption(image: Raster, top: number): boolean {
  const hits: Array<{ x: number; y: number }> = [];
  for (let y = 1; y < top; y++) {
    for (let x = 0; x < image.width; x++) {
      const i = (y * image.width + x) * 4;
      const r = image.data[i];
      const g = image.data[i + 1];
      const b = image.data[i + 2];
      if (r > 150 && g > 110 && b < 100 && r > b + 40) hits.push({ x, y });
    }
  }
  if (hits.length < 12) return false;
  const limit = Math.max(16, Math.round(image.width * 0.06));
  let best = 0;
  let bestRows = 0;
  for (const hit of hits) {
    const rows = new Set<number>();
    let count = 0;
    for (const other of hits) {
      if (other.x < hit.x || other.x > hit.x + limit) continue;
      count += 1;
      rows.add(other.y);
    }
    if (count > best) {
      best = count;
      bestRows = rows.size;
    }
  }
  // Scattered gold from other windows can fill a short run. A covered WORLD
  // caption keeps most of the top-band gold inside that one cluster.
  return best >= 12 && bestRows >= 4 && best / hits.length >= 0.75;
}

/**
 * Ritual Favours is a dark grid of item cells. This check stays on a downscaled
 * image and does not run the full icon matcher.
 */
export function ritualSignature(image: Raster): boolean {
  const band = favoursTitleBand(image);
  if (!band) return false;
  const width = image.width;
  const height = image.height;
  let dark = 0;
  let samples = 0;
  const x0 = Math.max(0, band.x - Math.round(width * 0.04));
  const x1 = Math.min(width, band.x + band.width + Math.round(width * 0.08));
  const y0 = Math.min(height - 1, band.y + Math.round(height * 0.04));
  const y1 = Math.min(height, band.y + Math.round(height * 0.38));
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const i = (y * width + x) * 4;
      const lum = (image.data[i] + image.data[i + 1] + image.data[i + 2]) / 3;
      samples += 1;
      if (lum < 42) dark += 1;
    }
  }
  return samples > 30 && dark / samples > 0.35;
}

function favoursTitleBand(image: Raster): { x: number; y: number; width: number } | null {
  const y0 = Math.round(image.height * 0.08);
  const y1 = Math.round(image.height * 0.24);
  const minSpan = Math.round(image.width * 0.05);
  const maxSpan = Math.round(image.width * 0.11);
  for (let y = y0; y < y1; y += 1) {
    let start = -1;
    let prev = -2;
    let count = 0;
    const consider = (end: number) => {
      const span = end - start;
      if (count >= 10 && span >= minSpan && span <= maxSpan) return { x: start, y, width: span };
      return null;
    };
    for (let x = Math.round(image.width * 0.12); x < Math.round(image.width * 0.72); x++) {
      const i = (y * image.width + x) * 4;
      const r = image.data[i];
      const g = image.data[i + 1];
      const b = image.data[i + 2];
      const gold = r > 150 && g > 90 && g < 210 && b < 120 && r > b + 35;
      if (!gold) continue;
      if (start < 0 || x - prev > 6) {
        if (start >= 0) {
          const hit = consider(prev);
          if (hit) return hit;
        }
        start = x;
        count = 1;
      } else {
        count += 1;
      }
      prev = x;
    }
    if (start >= 0) {
      const hit = consider(prev);
      if (hit) return hit;
    }
  }
  return null;
}

export function contentHash(image: Raster): string {
  let hash = 2166136261;
  const stepX = Math.max(1, Math.floor(image.width / 48));
  const stepY = Math.max(1, Math.floor(image.height / 28));
  for (let y = 0; y < image.height; y += stepY) {
    for (let x = 0; x < image.width; x += stepX) {
      const i = (y * image.width + x) * 4;
      hash ^= image.data[i];
      hash = Math.imul(hash, 16777619);
      hash ^= image.data[i + 1];
      hash = Math.imul(hash, 16777619);
      hash ^= image.data[i + 2];
      hash = Math.imul(hash, 16777619);
    }
  }
  return (hash >>> 0).toString(16);
}

export interface WatchState {
  misses: number;
  lastHash: string | null;
  lastKind: RouteKind;
  showing: boolean;
}

export function nextWatchState(state: WatchState, decision: RouteDecision, hash: string): WatchState & { action: "scan" | "hide" | "keep" | "idle" } {
  if (decision.kind === "none") {
    const misses = state.misses + 1;
    if (state.showing && misses >= 2) {
      return { misses, lastHash: null, lastKind: "none", showing: false, action: "hide" };
    }
    return { ...state, misses, action: state.showing ? "keep" : "idle" };
  }
  if (state.showing && state.lastHash === hash && state.lastKind === decision.kind) {
    return { ...state, misses: 0, action: "keep" };
  }
  return { misses: 0, lastHash: hash, lastKind: decision.kind, showing: true, action: "scan" };
}
