import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { DisplayCurrency } from "../core/prices/displayCurrency.js";
import { PriceLine } from "../core/prices/types.js";
import { resolveTesseract } from "../core/recognition/ocr.js";
import { scanRuneshapeImage } from "../core/recognition/scan.js";

interface ScanMessage {
  type?: string;
  imagePath?: string;
  prices?: PriceLine[];
  appRoot?: string;
  displayCurrency?: DisplayCurrency;
  pluginRoot?: string;
}

function send(message: unknown): void {
  if (process.send) process.send(message);
}

process.on("message", async (message: ScanMessage) => {
  if (message.type !== "scan" || !message.imagePath) return;
  try {
    if (message.appRoot) process.env.EXILE_APP_ROOT = message.appRoot;
    const location = resolveTesseract(message.appRoot);
    process.env.EXILE_TESSERACT = location.command;
    if (location.tessdataDir) process.env.EXILE_TESSDATA = location.tessdataDir;
    const bytes = await readFile(message.imagePath);
    const scan = await scanWithPluginOrHost(bytes, message);
    send({ type: "scan-result", scan });
  } catch (error) {
    send({ type: "scan-error", message: error instanceof Error ? error.message : String(error) });
  }
});

async function scanWithPluginOrHost(bytes: Buffer, message: ScanMessage) {
  const options = {
    prices: message.prices ?? [],
    displayCurrency: message.displayCurrency ?? "auto",
  };
  if (message.pluginRoot) {
    const require = createRequire(join(message.pluginRoot, "index.cjs"));
    const modulePath = join(message.pluginRoot, "lib", "core", "recognition", "scan.js");
    try {
      const pluginScan = require(modulePath) as { scanRuneshapeImage?: typeof scanRuneshapeImage };
      if (typeof pluginScan.scanRuneshapeImage === "function") {
        return pluginScan.scanRuneshapeImage(bytes, options);
      }
    } catch {
      // Fall back to the scan code shipped with the host.
    }
  }
  return scanRuneshapeImage(bytes, options);
}

send({ type: "hello" });
