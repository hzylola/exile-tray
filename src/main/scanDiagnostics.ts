import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ScanResult } from "../core/recognition/scan.js";

export const FAILED_CAPTURE_NAME = "last-failed-scan.png";

export function failedCapturePath(userDataDir: string): string {
  return join(userDataDir, FAILED_CAPTURE_NAME);
}

/** Keep one local copy of the latest failed capture. The file is overwritten and never uploaded. */
export function saveFailedCapture(userDataDir: string, imagePath: string): string | null {
  if (!existsSync(imagePath)) return null;
  mkdirSync(userDataDir, { recursive: true });
  const dest = failedCapturePath(userDataDir);
  copyFileSync(imagePath, dest);
  return dest;
}

export function formatScanLog(scan: ScanResult): string {
  const rows = scan.rows.map((row) => row.raw || row.cleaned || "").join(" | ");
  return [
    "scan",
    `size=${scan.imageWidth}x${scan.imageHeight}`,
    `found=${scan.found}`,
    `stage=${scan.failureStage ?? "ok"}`,
    `method=${scan.detectionMethod ?? "none"}`,
    `rows=${scan.rows.length}`,
    `badges=${scan.badges.length}`,
    `elapsed=${scan.elapsedMs}ms`,
    `ocr=${rows || "-"}`,
  ].join(" ");
}
