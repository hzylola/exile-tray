import { readFileSync } from "node:fs";
import os from "node:os";

os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL);
import { classifyRaster, RouteDecision, runeshapePresent } from "../core/router.js";
import { favoursCues } from "../core/windowCues.js";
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
  if (message.type === "locate" && message.imagePath) {
    try {
      const image = decodeImage(readFileSync(message.imagePath));
      const kind = message.kind ?? "none";
      let region: Rect | null = null;
      if (kind === "expedition" && runeshapePresent(image)) {
        const panel = detectRuneshapePanelDetailed(image).detection?.panel ?? expectedPanelRect(image);
        // The reward reader scales the book with window height, so the scan crop
        // keeps the full window height and only the left panel strip.
        const badgeRoom = Math.round(image.height * 0.18);
        region = {
          x: 0,
          y: 0,
          width: Math.min(image.width, panel.x + panel.width + badgeRoom),
          height: image.height,
        };
      }
      if (kind === "altars" && favoursCues(image).open) {
        const grid = locateFavoursGrid(image);
        if (grid) {
          const x = Math.max(0, Math.round(grid.x) - 80);
          const y = Math.max(0, Math.round(grid.y) - 140);
          region = {
            x,
            y,
            width: Math.min(image.width - x, Math.round(grid.columns * grid.cell) + 220),
            height: Math.min(image.height - y, Math.round(grid.rows * grid.cell) + 280),
          };
        }
      }
      send({
        type: "watch-result",
        requestId: message.requestId,
        decision: { kind: region ? kind : "none", atlas: false, elapsedMs: 0, reason: region ? "located" : "not located" },
        hash: "",
        samples: [],
        region,
        width: image.width,
        height: image.height,
        matches: Boolean(region),
        elapsedMs: 0,
      });
    } catch (error) {
      send({ type: "watch-error", requestId: message.requestId, message: error instanceof Error ? error.message : String(error) });
    }
    return;
  }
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
