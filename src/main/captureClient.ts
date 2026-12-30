import { spawn, ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Raster } from "../core/recognition/image.js";

export interface CaptureInfo {
  method: string;
  width: number;
  height: number;
  x: number;
  y: number;
  dpiScale: number;
  captureMs: number;
  gapMs: number;
}

export interface CaptureRectPixels extends CaptureInfo {
  rectX: number;
  rectY: number;
  image: Raster;
}

export function captureHelperPath(appRoot: string): string {
  const packaged = join(appRoot, "dist", "resources", "exile-capture.exe");
  if (existsSync(packaged)) return packaged;
  return join(appRoot, "resources", "exile-capture.exe");
}

/** One persistent capture helper. Frames stay in the helper; callers read rectangles. */
export class CaptureClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = Buffer.alloc(0);
  private waiters: Array<() => void> = [];
  private queue: Promise<unknown> = Promise.resolve();
  private attached = "";
  lastInfo: CaptureInfo | null = null;

  constructor(private readonly exePath: string) {}

  start(): void {
    if (this.child || process.platform !== "win32") return;
    if (!existsSync(this.exePath)) return;
    const child = spawn(this.exePath, [], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;
    child.stdout.on("data", (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      for (const waiter of this.waiters.splice(0)) waiter();
    });
    child.on("exit", () => {
      if (this.child === child) this.child = null;
      this.attached = "";
    });
    void this.command("PING").catch(() => undefined);
  }

  stop(): void {
    const child = this.child;
    this.child = null;
    this.attached = "";
    if (!child) return;
    try { child.stdin.write("QUIT\n"); } catch { /* The helper may already be gone. */ }
    child.kill();
  }

  async attach(title: string): Promise<CaptureInfo> {
    if (this.attached === title && this.lastInfo) {
      const info = await this.info();
      if (info.width === this.lastInfo.width && info.height === this.lastInfo.height) return info;
    }
    const reply = await this.command(`ATTACH ${title}`);
    this.attached = title;
    this.lastInfo = reply.info;
    return reply.info;
  }

  info(): Promise<CaptureInfo> {
    return this.command("INFO").then((reply) => {
      this.lastInfo = reply.info;
      return reply.info;
    });
  }

  async sample(points: Array<{ x: number; y: number }>): Promise<Uint8Array> {
    const args = points.map((point) => `${Math.round(point.x)},${Math.round(point.y)}`).join(" ");
    const reply = await this.command(`SAMPLE ${args}`);
    return new Uint8Array(reply.bytes);
  }

  async rect(x: number, y: number, width: number, height: number): Promise<CaptureRectPixels> {
    const reply = await this.command(`RECT ${Math.round(x)} ${Math.round(y)} ${Math.round(width)} ${Math.round(height)}`);
    const rectW = Number(reply.info.rectW ?? width);
    const rectH = Number(reply.info.rectH ?? height);
    return {
      ...reply.info,
      rectX: Number(reply.info.rectX ?? x),
      rectY: Number(reply.info.rectY ?? y),
      image: { width: rectW, height: rectH, data: new Uint8Array(reply.bytes) },
    };
  }

  frame(): Promise<CaptureRectPixels> {
    return this.command("FRAME").then((reply) => ({
      ...reply.info,
      rectX: 0,
      rectY: 0,
      image: { width: reply.info.width, height: reply.info.height, data: new Uint8Array(reply.bytes) },
    }));
  }

  mask(rects: Array<{ x: number; y: number; width: number; height: number }>): Promise<void> {
    const args = rects.flatMap((rect) => [Math.round(rect.x), Math.round(rect.y), Math.round(rect.width), Math.round(rect.height)]);
    return this.command(`MASK ${args.join(" ")}`).then(() => undefined);
  }

  setTopmost(hwnd: string): Promise<void> {
    return this.command(`TOPMOST ${hwnd}`).then(() => undefined);
  }

  async aboveGame(hwnd: string): Promise<boolean> {
    const reply = await this.command(`ABOVE ${hwnd}`);
    return reply.raw.above === true;
  }

  private command(line: string): Promise<{ info: CaptureInfo & Record<string, unknown>; bytes: Buffer; raw: Record<string, unknown> }> {
    const run = this.queue.then(() => this.send(line));
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  private async send(line: string): Promise<{ info: CaptureInfo & Record<string, unknown>; bytes: Buffer; raw: Record<string, unknown> }> {
    this.start();
    const child = this.child;
    if (!child) throw new Error("The capture helper is not running.");
    child.stdin.write(`${line}\n`);
    const header = await this.readLine();
    if (header.startsWith("ERR ")) throw new Error(header.slice(4));
    const match = /^OK (\d+) (\{.*\})$/.exec(header);
    if (!match) throw new Error("The capture helper returned an unreadable reply.");
    const count = Number(match[1]);
    const raw = JSON.parse(match[2]) as Record<string, unknown>;
    const bytes = count > 0 ? await this.readBytes(count) : Buffer.alloc(0);
    const info = {
      method: String(raw.method ?? "none"),
      width: Number(raw.width ?? 0),
      height: Number(raw.height ?? 0),
      x: Number(raw.x ?? 0),
      y: Number(raw.y ?? 0),
      dpiScale: Number(raw.dpiScale ?? 1),
      captureMs: Number(raw.captureMs ?? 0),
      gapMs: Number(raw.gapMs ?? 0),
      ...raw,
    };
    return { info, bytes, raw };
  }

  private readLine(): Promise<string> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The capture helper timed out.")), 8000);
      const tryRead = () => {
        const newline = this.buffer.indexOf(0x0a);
        if (newline < 0) {
          this.waiters.push(tryRead);
          return;
        }
        clearTimeout(timer);
        const line = this.buffer.subarray(0, newline).toString("utf8").replace(/\r$/, "");
        this.buffer = this.buffer.subarray(newline + 1);
        resolve(line);
      };
      tryRead();
    });
  }

  private readBytes(count: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The capture helper timed out while reading pixels.")), 8000);
      const tryRead = () => {
        if (this.buffer.length < count) {
          this.waiters.push(tryRead);
          return;
        }
        clearTimeout(timer);
        const bytes = this.buffer.subarray(0, count);
        this.buffer = this.buffer.subarray(count);
        resolve(Buffer.from(bytes));
      };
      tryRead();
    });
  }
}
