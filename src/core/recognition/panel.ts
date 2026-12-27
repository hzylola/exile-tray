import { luminance, Raster, Rect } from "./image.js";

export interface PanelDetection {
  panel: Rect;
  header: Rect;
  rows: RewardBand[];
  headerScore: number;
}

export interface RewardBand {
  box: Rect;
  textBox: Rect;
  twoLine: boolean;
}

/**
 * Path of Exile scales this book with window height and anchors it to the left edge.
 * Coordinates below are fractions of window height, then refined against the parchment.
 */
export function detectRuneshapePanel(image: Raster): PanelDetection | null {
  const { width, height } = image;
  if (width < 320 || height < 240) return null;

  const leftEdge = findLeftEdge(image);
  if (leftEdge == null) return null;
  const rightEdge = findRightEdge(image, leftEdge);
  if (rightEdge == null) return null;
  const left = leftEdge;
  const right = rightEdge;

  const panelWidth = right - left;
  const widthOverHeight = panelWidth / height;
  if (widthOverHeight < 0.40 || widthOverHeight > 0.64) return null;
  if (left / height > 0.16) return null;
  if (right / height < 0.42 || right / height > 0.66) return null;

  const topEdge = findTopEdge(image, left, right);
  if (topEdge == null) return null;
  const bottomEdge = findBottomEdge(image, left, right, topEdge);
  if (bottomEdge == null) return null;
  const top = topEdge;
  const bottom = bottomEdge;
  if (bottom - top < height * 0.28) return null;

  const panel: Rect = { x: left, y: top, width: panelWidth, height: bottom - top };
  const header: Rect = {
    x: left + Math.round(panelWidth * 0.08),
    y: top + Math.round(height * 0.008),
    width: Math.round(panelWidth * 0.84),
    height: Math.max(12, Math.round(height * 0.055)),
  };
  const headerScore = parchmentFraction(image, header);
  if (headerScore < 0.18) return null;

  const rows = findRewardBands(image, panel);
  if (rows.length === 0) return null;
  return { panel, header, rows, headerScore };
}

function findLeftEdge(image: Raster): number | null {
  const { height } = image;
  const y0 = Math.round(height * 0.14);
  const y1 = Math.round(height * 0.42);
  const limit = Math.min(image.width - 2, Math.round(height * 0.18));
  for (let x = 0; x < limit; x++) {
    if (columnMedian(image, x, y0, y1) >= 105 && columnMedian(image, Math.min(image.width - 1, x + 6), y0, y1) >= 115) {
      let edge = x;
      while (edge > 0 && columnMedian(image, edge - 1, y0, y1) >= 70) edge -= 1;
      return edge;
    }
  }
  return null;
}

function findRightEdge(image: Raster, left: number): number | null {
  const { height, width } = image;
  const y0 = Math.round(height * 0.16);
  const y1 = Math.round(height * 0.42);
  const start = Math.min(width - 3, left + Math.round(height * 0.38));
  const end = Math.min(width - 2, left + Math.round(height * 0.70));
  let lastBright = start;
  for (let x = start; x <= end; x++) {
    const median = columnMedian(image, x, y0, y1);
    if (median >= 100) lastBright = x;
    else if (x > lastBright + 2 && median < 90) {
      const next = columnMedian(image, Math.min(width - 1, x + 4), y0, y1);
      if (next < 95) return lastBright + 1;
    }
  }
  return lastBright > start ? lastBright + 1 : null;
}

function findTopEdge(image: Raster, left: number, right: number): number | null {
  const limit = Math.round(image.height * 0.22);
  const x0 = left + Math.round((right - left) * 0.2);
  const x1 = right - Math.round((right - left) * 0.15);
  for (let y = 0; y < limit; y++) {
    if (rowMedian(image, y, x0, x1) >= 95) return y;
  }
  return null;
}

function findBottomEdge(image: Raster, left: number, right: number, top: number): number | null {
  const x0 = left + Math.round((right - left) * 0.18);
  const x1 = right - Math.round((right - left) * 0.12);
  let last = top;
  let darkRun = 0;
  const start = Math.min(image.height - 1, top + Math.round(image.height * 0.2));
  for (let y = start; y < image.height; y++) {
    if (rowMedian(image, y, x0, x1) >= 88) {
      last = y;
      darkRun = 0;
    } else {
      darkRun += 1;
      if (darkRun >= Math.max(4, Math.round(image.height * 0.012)) && last > top) return last + 1;
    }
  }
  return last > top ? last + 1 : null;
}

function findRewardBands(image: Raster, panel: Rect): RewardBand[] {
  const headerBottom = panel.y + Math.round(image.height * 0.048);
  const searchBottom = Math.min(image.height - 1, panel.y + panel.height - Math.round(image.height * 0.02));
  const x0 = panel.x + Math.round(panel.width * 0.22);
  const x1 = panel.x + Math.round(panel.width * 0.9);
  const bright: boolean[] = [];
  for (let y = headerBottom; y <= searchBottom; y++) {
    bright[y] = brightFraction(image, y, x0, x1) >= 0.42;
  }

  const raw: Array<{ y0: number; y1: number }> = [];
  let y = headerBottom;
  while (y <= searchBottom) {
    if (!bright[y]) {
      y += 1;
      continue;
    }
    const y0 = y;
    while (y <= searchBottom && bright[y]) y += 1;
    raw.push({ y0, y1: y - 1 });
  }

  const merged: Array<{ y0: number; y1: number }> = [];
  const joinGap = Math.max(2, Math.round(image.height * 0.0045));
  const twoLineMax = Math.round(image.height * 0.085);
  for (const band of raw) {
    const prev = merged[merged.length - 1];
    const gap = prev ? band.y0 - prev.y1 : 99;
    const combined = prev ? band.y1 - prev.y0 + 1 : 0;
    // A five-rune reward uses two parchment lines with a darker seam between them.
    if (prev && gap <= joinGap && combined <= twoLineMax) prev.y1 = band.y1;
    else merged.push({ ...band });
  }

  const expected = Math.max(10, image.height * 0.036);
  const kept = merged.filter((band) => {
    const h = band.y1 - band.y0 + 1;
    const clipped = band.y1 >= panel.y + panel.height - Math.round(image.height * 0.012);
    if (h < expected * 0.62) return false;
    if (clipped && h < expected * 0.85) return false;
    return true;
  });

  const singles = kept
    .map((band) => band.y1 - band.y0 + 1)
    .filter((h) => h < expected * 1.45)
    .sort((a, b) => a - b);
  const singleHeight = singles.length ? singles[Math.floor(singles.length / 2)] : expected;

  return kept.map((band) => {
    const height = band.y1 - band.y0 + 1;
    const twoLine = height >= singleHeight * 1.5;
    const textTop = twoLine ? band.y0 + Math.floor(height * 0.48) : band.y0;
    // Single-line rewards start farther left. Five-rune rows put the reward on the lower line, farther right.
    const textLeftFrac = twoLine ? 0.42 : 0.3;
    const textBox: Rect = {
      x: panel.x + Math.round(panel.width * textLeftFrac),
      y: textTop,
      width: Math.round(panel.width * (0.935 - textLeftFrac)),
      height: band.y1 - textTop + 1,
    };
    return {
      box: { x: panel.x, y: band.y0, width: panel.width, height },
      textBox,
      twoLine,
    };
  });
}

function columnMedian(image: Raster, x: number, y0: number, y1: number): number {
  const values: number[] = [];
  const step = Math.max(1, Math.floor((y1 - y0) / 40));
  for (let y = y0; y <= y1; y += step) values.push(luminance(image, x, y));
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)] ?? 0;
}

function rowMedian(image: Raster, y: number, x0: number, x1: number): number {
  const values: number[] = [];
  const step = Math.max(1, Math.floor((x1 - x0) / 40));
  for (let x = x0; x <= x1; x += step) values.push(luminance(image, x, y));
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)] ?? 0;
}

function brightFraction(image: Raster, y: number, x0: number, x1: number): number {
  let bright = 0;
  let total = 0;
  for (let x = x0; x <= x1; x += 2) {
    total += 1;
    if (luminance(image, x, y) >= 158) bright += 1;
  }
  return total ? bright / total : 0;
}

function parchmentFraction(image: Raster, rect: Rect): number {
  let hit = 0;
  let total = 0;
  const x1 = Math.min(image.width - 1, rect.x + rect.width);
  const y1 = Math.min(image.height - 1, rect.y + rect.height);
  for (let y = Math.max(0, rect.y); y < y1; y += 2) {
    for (let x = Math.max(0, rect.x); x < x1; x += 2) {
      total += 1;
      const i = (y * image.width + x) * 4;
      const r = image.data[i];
      const g = image.data[i + 1];
      const b = image.data[i + 2];
      const lum = (r + g + b) / 3;
      if (lum > 110 && r > 100 && g > 85 && r + 6 >= g && g + 16 >= b) hit += 1;
    }
  }
  return total ? hit / total : 0;
}
