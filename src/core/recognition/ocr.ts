import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRaster, encodePng, Raster } from "./image.js";

export interface OcrEngine {
  recognize(image: Raster, psm: "6" | "7" | "11"): Promise<string>;
}

export interface TesseractLocation {
  command: string;
  tessdataDir: string | null;
}

export function resolveTesseract(appRoot?: string): TesseractLocation {
  const envCommand = process.env.EXILE_TESSERACT;
  const envData = process.env.EXILE_TESSDATA;
  if (envCommand && existsSync(envCommand)) {
    return { command: envCommand, tessdataDir: envData && existsSync(envData) ? envData : null };
  }

  const roots = [
    appRoot,
    process.env.EXILE_APP_ROOT,
    join(process.cwd(), "dist"),
    process.cwd(),
  ].filter((value): value is string => Boolean(value));

  if (process.platform === "win32") {
    for (const root of roots) {
      const command = join(root, "resources", "tesseract", "tesseract.exe");
      const tessdataDir = join(root, "resources", "tesseract", "tessdata");
      if (existsSync(command) && existsSync(join(tessdataDir, "eng.traineddata"))) {
        return { command, tessdataDir };
      }
      const packaged = join(root, "dist", "resources", "tesseract", "tesseract.exe");
      const packagedData = join(root, "dist", "resources", "tesseract", "tessdata");
      if (existsSync(packaged) && existsSync(join(packagedData, "eng.traineddata"))) {
        return { command: packaged, tessdataDir: packagedData };
      }
    }
  }

  return { command: "tesseract", tessdataDir: envData && existsSync(envData) ? envData : null };
}

export function createTesseractEngine(location = resolveTesseract()): OcrEngine {
  return {
    async recognize(image, psm) {
      const dir = await mkdtemp(join(tmpdir(), "exile-ocr-"));
      const file = join(dir, "crop.png");
      try {
        await writeFile(file, encodePng(image));
        return await runTesseract(location, file, psm);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

/** Limit concurrent Tesseract processes so row reads can overlap without flooding the machine. */
export function createOcrPool(size = 3, engine: OcrEngine = createTesseractEngine()): OcrEngine {
  const limit = Math.max(1, size);
  let active = 0;
  const waiting: Array<() => void> = [];

  const acquire = () => new Promise<void>((resolve) => {
    if (active < limit) {
      active += 1;
      resolve();
      return;
    }
    waiting.push(() => {
      active += 1;
      resolve();
    });
  });

  const release = () => {
    active -= 1;
    const next = waiting.shift();
    if (next) next();
  };

  return {
    async recognize(image, psm) {
      await acquire();
      try {
        return await engine.recognize(image, psm);
      } finally {
        release();
      }
    },
  };
}

export async function warmupOcr(engine: OcrEngine): Promise<void> {
  const image = createRaster(48, 16, 255);
  try {
    await engine.recognize(image, "7");
  } catch {
    // A failed warmup must not stop later scans.
  }
}

function runTesseract(location: TesseractLocation, file: string, psm: string): Promise<string> {
  const args = [file, "stdout", "--psm", psm, "-l", "eng"];
  if (location.tessdataDir) args.push("--tessdata-dir", location.tessdataDir);
  return new Promise((resolve, reject) => {
    const child = spawn(location.command, args, {
      windowsHide: true,
      env: { ...process.env, OMP_THREAD_LIMIT: "1" },
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("OCR timed out."));
    }, 15000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr.trim() || `OCR exited with code ${code}.`));
        return;
      }
      resolve(stdout);
    });
  });
}
