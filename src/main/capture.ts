import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export interface WindowCapture {
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  path: string;
}

export function captureScriptPath(appRoot: string): string {
  const packaged = join(appRoot, "dist", "resources", "capture.ps1");
  if (existsSync(packaged)) return packaged;
  return join(appRoot, "resources", "capture.ps1");
}

export function escapeScriptPath(appRoot: string): string {
  const packaged = join(appRoot, "dist", "resources", "escape.ps1");
  if (existsSync(packaged)) return packaged;
  return join(appRoot, "resources", "escape.ps1");
}

/** One capture of the focused game window. */
export function captureGameWindow(scriptPath: string, title: string, outPath: string): Promise<WindowCapture> {
  return runPowerShell(scriptPath, [title, outPath]).then((stdout) => {
    const parsed = JSON.parse(stdout) as WindowCapture & { ok?: boolean; error?: string };
    if (!parsed.ok) throw new Error(parsed.error || "The game window could not be captured.");
    return parsed;
  });
}

export function escapeIsDown(scriptPath: string): Promise<boolean> {
  return runPowerShell(scriptPath, []).then((stdout) => {
    const parsed = JSON.parse(stdout) as { escape?: boolean };
    return Boolean(parsed.escape);
  });
}

function runPowerShell(scriptPath: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, ...args],
      { windowsHide: true },
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("The window capture timed out."));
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
    child.on("close", (code) => {
      clearTimeout(timer);
      const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? "";
      if (!line) {
        reject(new Error(stderr.trim() || `Capture exited with code ${code}.`));
        return;
      }
      resolve(line);
    });
  });
}
