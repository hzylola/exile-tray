import { locateFavoursGrid } from "./recognition/altars/grid.js";
import { Raster } from "./recognition/image.js";
import { findLogbookTooltip, findRumourRows } from "./recognition/logbook.js";
import { detectRuneshapePanelDetailed } from "./recognition/panel.js";

/** A saved region still belongs to its screen only when that screen's structure is present. */
export function regionStillMatches(image: Raster, kind: string): boolean {
  if (kind === "expedition") return expeditionRegion(image);
  if (kind === "logbook") return logbookRegion(image);
  if (kind === "altars") return altarsRegion(image);
  return false;
}

function expeditionRegion(image: Raster): boolean {
  if (parchmentShare(image) < 0.32) return false;
  const detected = detectRuneshapePanelDetailed(image).detection;
  if (detected && detected.rows.length >= 2 && detected.headerScore >= 0.2) return true;
  return rewardBands(image) >= 2 && parchmentShare(image) > 0.4;
}

function logbookRegion(image: Raster): boolean {
  const tooltip = findLogbookTooltip(image) ?? (
    image.width < 900 && parchmentShare(image) > 0.35
      ? { x: 0, y: 0, width: image.width, height: image.height }
      : null
  );
  if (!tooltip) return false;
  return findRumourRows(image, tooltip).length >= 2;
}

function altarsRegion(image: Raster): boolean {
  if (darkShare(image) < 0.28) return false;
  // A dark map can pass a loose edge count. The Favours grid itself has to lock.
  return locateFavoursGrid(image) != null || (image.width < 900 && cellEdges(image) >= 8);
}

function parchmentShare(image: Raster): number {
  let hit = 0;
  let total = 0;
  for (let y = 0; y < image.height; y += 3) {
    for (let x = 0; x < image.width; x += 3) {
      const i = (y * image.width + x) * 4;
      const r = image.data[i];
      const g = image.data[i + 1];
      const b = image.data[i + 2];
      const lum = (r + g + b) / 3;
      const spread = Math.max(r, g, b) - Math.min(r, g, b);
      total += 1;
      if (lum >= 90 && lum <= 200 && spread <= 55 && r + 8 >= b) hit += 1;
    }
  }
  return total ? hit / total : 0;
}

function darkShare(image: Raster): number {
  let dark = 0;
  let total = 0;
  for (let y = 0; y < image.height; y += 3) {
    for (let x = 0; x < image.width; x += 3) {
      const i = (y * image.width + x) * 4;
      total += 1;
      if ((image.data[i] + image.data[i + 1] + image.data[i + 2]) / 3 < 48) dark += 1;
    }
  }
  return total ? dark / total : 0;
}

function rewardBands(image: Raster): number {
  let bands = 0;
  let inBand = false;
  for (let y = Math.round(image.height * 0.18); y < image.height * 0.9; y++) {
    let dark = 0;
    let samples = 0;
    for (let x = Math.round(image.width * 0.12); x < image.width * 0.88; x += 2) {
      const i = (y * image.width + x) * 4;
      const lum = (image.data[i] + image.data[i + 1] + image.data[i + 2]) / 3;
      samples += 1;
      if (lum < 90) dark += 1;
    }
    const ink = samples > 0 && dark / samples > 0.08;
    if (ink && !inBand) bands += 1;
    inBand = ink;
  }
  return bands;
}

function cellEdges(image: Raster): number {
  const colEdge = new Array<number>(image.width).fill(0);
  const rows = Math.max(1, Math.floor(image.height / 2));
  for (let y = 1; y < image.height - 1; y += 2) {
    for (let x = 1; x < image.width; x++) {
      const i = (y * image.width + x) * 4;
      const j = (y * image.width + x - 1) * 4;
      const lum = (image.data[i] + image.data[i + 1] + image.data[i + 2]) / 3;
      const prev = (image.data[j] + image.data[j + 1] + image.data[j + 2]) / 3;
      if (Math.abs(lum - prev) > 16) colEdge[x] += 1;
    }
  }
  let strong = 0;
  for (let x = 1; x < image.width; x++) if (colEdge[x] > rows / 5) strong += 1;
  return strong;
}
