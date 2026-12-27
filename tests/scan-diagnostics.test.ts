import { mkdtemp, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { failedCapturePath, formatScanLog, saveFailedCapture } from "../src/main/scanDiagnostics.js";
import { ScanResult } from "../src/core/recognition/scan.js";

describe("scan diagnostics", () => {
  it("logs the scan size, failure stage, and OCR rows", () => {
    const scan = {
      found: false,
      status: "Runeshape panel not found",
      headerText: "",
      headerVerified: false,
      panel: null,
      rows: [],
      badges: [],
      elapsedMs: 131,
      imageWidth: 1920,
      imageHeight: 1080,
      failureStage: "left-edge",
      detectionMethod: null,
    } as ScanResult;
    expect(formatScanLog(scan)).toContain("size=1920x1080");
    expect(formatScanLog(scan)).toContain("stage=left-edge");
    expect(formatScanLog(scan)).toContain("found=false");
  });

  it("overwrites one local failed capture and does not invent a second file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exile-failed-scan-"));
    const first = join(dir, "first.png");
    const second = join(dir, "second.png");
    await writeFile(first, "first-capture");
    await writeFile(second, "second-capture");
    const saved = saveFailedCapture(dir, first);
    expect(saved).toBe(failedCapturePath(dir));
    saveFailedCapture(dir, second);
    expect(await readFile(failedCapturePath(dir), "utf8")).toBe("second-capture");
  });

  it("captures the game client area with per-monitor DPI awareness", () => {
    const script = readFileSync(join(__dirname, "../resources/capture.ps1"), "utf8");
    expect(script).toContain("SetProcessDpiAwarenessContext");
    expect(script).toContain("GetClientRect");
    expect(script).toContain("ClientToScreen");
    expect(script).not.toContain("GetWindowRect");
    const overlay = readFileSync(join(__dirname, "../src/main/overlay.ts"), "utf8");
    expect(overlay).toContain("screenToDipRect");
  });
});
