import { readFileSync } from "node:fs";
import { classifyRaster, RouteDecision, windowSignature } from "../core/router.js";
import { decodeImage, Raster } from "../core/recognition/image.js";
import { detectRuneshapePanelDetailed, expectedPanelRect } from "../core/recognition/panel.js";
import { findLogbookTooltip } from "../core/recognition/logbook.js";
import { locateFavoursGrid } from "../core/recognition/altars/grid.js";
import { Rect } from "../core/recognition/image.js";

interface WatchMessage {
  type?: string;
  requestId?: number;
  imagePath?: string;
  kind?: string;
}

function send(message: unknown): void {
  if (process.send) process.send(message);
}

process.on("message", (message: WatchMessage) => {
  if (message.type === "region" && message.imagePath) {
    try {
      const image = decodeImage(readFileSync(message.imagePath));
      send({
        type: "watch-result",
        requestId: message.requestId,
        decision: { kind: message.kind ?? "none", atlas: false, elapsedMs: 0, reason: "region" },
        hash: regionHash(image),
        region: { x: 0, y: 0, width: image.width, height: image.height },
        width: image.width,
        height: image.height,
        matches: regionMatches(image, message.kind ?? "none"),
        elapsedMs: 0,
      });
    } catch (error) {
      send({ type: "watch-error", requestId: message.requestId, message: error instanceof Error ? error.message : String(error) });
    }
    return;
  }
  if (message.type !== "watch" || !message.imagePath) return;
  const started = Date.now();
  try {
    const image = decodeImage(readFileSync(message.imagePath));
    const decision = classifyRaster(image);
    const hash = windowSignature(image, decision.kind);
    const region = regionFor(image, decision);
    send({
      type: "watch-result",
      requestId: message.requestId,
      decision,
      hash,
      region,
      width: image.width,
      height: image.height,
      elapsedMs: Date.now() - started,
    });
  } catch (error) {
    send({
      type: "watch-error",
      requestId: message.requestId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
});

function regionFor(image: Raster, decision: RouteDecision): Rect | null {
  if (decision.kind === "expedition") {
    const detected = detectRuneshapePanelDetailed(image).detection;
    return detected?.panel ?? expectedPanelRect(image);
  }
  if (decision.kind === "logbook") return findLogbookTooltip(image);
  if (decision.kind === "altars") {
    const grid = locateFavoursGrid(image);
    if (!grid) return null;
    return {
      x: Math.round(grid.x),
      y: Math.round(grid.y),
      width: Math.round(grid.columns * grid.cell),
      height: Math.round(grid.rows * grid.cell),
    };
  }
  return null;
}

function regionHash(image: Raster): string {
  let hash = 2166136261;
  const stepX = Math.max(1, Math.floor(image.width / 32));
  const stepY = Math.max(1, Math.floor(image.height / 24));
  for (let y = 0; y < image.height; y += stepY) {
    for (let x = 0; x < image.width; x += stepX) {
      const i = (y * image.width + x) * 4;
      hash ^= image.data[i] >> 3;
      hash = Math.imul(hash, 16777619);
      hash ^= image.data[i + 1] >> 3;
      hash = Math.imul(hash, 16777619);
      hash ^= image.data[i + 2] >> 3;
      hash = Math.imul(hash, 16777619);
    }
  }
  return (hash >>> 0).toString(16);
}

function regionMatches(image: Raster, kind: string): boolean {
  if (kind === "logbook") return findLogbookTooltip(image) != null || parchmentShare(image) > 0.35;
  if (kind === "expedition") return parchmentShare(image) > 0.28;
  if (kind === "altars") return darkShare(image) > 0.25;
  return false;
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

send({ type: "hello" });
