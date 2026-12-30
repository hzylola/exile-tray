import { readFileSync } from "node:fs";
import { classifyRaster, RouteDecision } from "../core/router.js";
import { decodeImage, Raster } from "../core/recognition/image.js";
import { detectRuneshapePanelDetailed, expectedPanelRect } from "../core/recognition/panel.js";
import { findLogbookTooltip } from "../core/recognition/logbook.js";
import { locateFavoursGrid } from "../core/recognition/altars/grid.js";
import { Rect } from "../core/recognition/image.js";
import { sampleFrame } from "../core/frameSignature.js";
import { regionStillMatches } from "../core/regionMatch.js";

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
      const kind = message.kind ?? "none";
      const signature = sampleFrame(image);
      send({
        type: "watch-result",
        requestId: message.requestId,
        decision: { kind, atlas: false, elapsedMs: 0, reason: "region" },
        hash: signature.samples.join(","),
        samples: signature.samples,
        region: { x: 0, y: 0, width: image.width, height: image.height },
        width: image.width,
        height: image.height,
        matches: regionStillMatches(image, kind),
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
    const region = regionFor(image, decision);
    const signature = sampleFrame(image, region);
    send({
      type: "watch-result",
      requestId: message.requestId,
      decision,
      hash: signature.samples.join(","),
      samples: signature.samples,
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
    if (grid) {
      return {
        x: Math.round(grid.x),
        y: Math.round(grid.y),
        width: Math.round(grid.columns * grid.cell),
        height: Math.round(grid.rows * grid.cell),
      };
    }
    // A smoothed probe can classify Favours before the cell grid locks.
    return {
      x: Math.round(image.width * 0.18),
      y: Math.round(image.height * 0.16),
      width: Math.round(image.width * 0.36),
      height: Math.round(image.height * 0.62),
    };
  }
  return null;
}

send({ type: "hello" });
