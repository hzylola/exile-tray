import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CHECKERS } from "../core/checkers.js";
import { checkerBrowserUrl, configLooksLikeChecker } from "../core/checkers/listenPort.js";
import { checkerConfigDir, readOverlayKey } from "../core/checkers/trayActions.js";
import { GameId } from "../core/types.js";

export function listenScriptPath(appRoot: string): string {
  const packaged = join(appRoot, "dist", "resources", "checker-listen.ps1");
  if (existsSync(packaged)) return packaged;
  return join(appRoot, "resources", "checker-listen.ps1");
}

export function officialConfigDir(game: GameId, appData = process.env.APPDATA ?? ""): string {
  return checkerConfigDir(game, appData);
}

export function officialOverlayKey(game: GameId, appData = process.env.APPDATA ?? ""): string {
  const file = join(officialConfigDir(game, appData), "config.json");
  try {
    return readOverlayKey(readFileSync(file, "utf8"));
  } catch {
    return readOverlayKey(null);
  }
}

export async function findCheckerBrowserUrl(game: GameId, appRoot: string): Promise<string> {
  if (process.platform !== "win32") {
    throw new Error("Opening the checker page needs Windows.");
  }
  const processName = CHECKERS[game].processNames[0];
  const ports = await listCheckerPorts(listenScriptPath(appRoot), processName);
  for (const port of ports) {
    if (await portServesChecker(port)) return checkerBrowserUrl(port);
  }
  throw new Error(`${CHECKERS[game].displayName} is not serving its local page. Start the checker, then try again.`);
}

function listCheckerPorts(scriptPath: string, processName: string): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, processName],
      { windowsHide: true },
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Looking up the checker page timed out."));
    }, 8000);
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
    child.on("close", () => {
      clearTimeout(timer);
      const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? "";
      if (!line) {
        reject(new Error(stderr.trim() || "The checker port lookup returned nothing."));
        return;
      }
      try {
        const parsed = JSON.parse(line) as { ports?: number[] };
        resolve(Array.isArray(parsed.ports) ? parsed.ports.filter((port) => Number.isFinite(port)) : []);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  });
}

async function portServesChecker(port: number): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/config`, { signal: controller.signal });
    if (!response.ok) return false;
    return configLooksLikeChecker(await response.json());
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
