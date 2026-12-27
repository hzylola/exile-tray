import { BrowserWindow, screen } from "electron";
import { join } from "node:path";
import { ScanResult } from "../core/recognition/scan.js";

export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class PriceOverlay {
  private window: BrowserWindow | null = null;
  private hideTimer: NodeJS.Timeout | null = null;

  visible(): boolean {
    return Boolean(this.window && !this.window.isDestroyed() && this.window.isVisible());
  }

  hide(): void {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    if (this.window && !this.window.isDestroyed()) this.window.hide();
  }

  show(capture: CaptureRect, scan: ScanResult, timeoutSeconds: number): void {
    this.showBadges(
      capture,
      scan.imageWidth,
      scan.imageHeight,
      scan.found,
      scan.status,
      scan.badges.map((badge) => ({
        x: badge.anchor.x / scan.imageWidth,
        y: badge.anchor.y / scan.imageHeight,
        priceText: badge.priceText,
        detail: badge.detail,
      })),
      timeoutSeconds,
    );
  }

  showBadges(
    capture: CaptureRect,
    imageWidth: number,
    imageHeight: number,
    found: boolean,
    status: string | null,
    badges: Array<{ x: number; y: number; priceText: string; detail?: string | null }>,
    timeoutSeconds: number,
  ): void {
    const window = this.ensureWindow();
    // Capture coordinates are physical pixels. Electron window bounds are DIP.
    const dip = screen.screenToDipRect(null, {
      x: capture.x,
      y: capture.y,
      width: capture.width,
      height: capture.height,
    });
    window.setBounds({
      x: Math.round(dip.x),
      y: Math.round(dip.y),
      width: Math.round(dip.width),
      height: Math.round(dip.height),
    });
    window.setIgnoreMouseEvents(true, { forward: true });
    window.showInactive();
    window.webContents.send("overlay:update", {
      imageWidth,
      imageHeight,
      found,
      status,
      badges,
    });
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.hide(), Math.max(3, timeoutSeconds) * 1000);
  }

  showStatus(message: string, timeoutSeconds: number): void {
    const point = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(point);
    // display.bounds are already DIP, so place the status window directly.
    const window = this.ensureWindow();
    window.setBounds({
      x: Math.round(display.bounds.x),
      y: Math.round(display.bounds.y),
      width: Math.round(display.bounds.width),
      height: Math.round(display.bounds.height),
    });
    window.setIgnoreMouseEvents(true, { forward: true });
    window.showInactive();
    window.webContents.send("overlay:update", {
      imageWidth: display.bounds.width,
      imageHeight: display.bounds.height,
      found: false,
      status: message,
      badges: [],
    });
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.hide(), Math.max(3, timeoutSeconds) * 1000);
  }

  destroy(): void {
    this.hide();
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = null;
  }

  private ensureWindow(): BrowserWindow {
    if (this.window && !this.window.isDestroyed()) return this.window;
    this.window = new BrowserWindow({
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      fullscreenable: false,
      webPreferences: {
        preload: join(__dirname, "overlayPreload.js"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    this.window.setAlwaysOnTop(true, "screen-saver");
    this.window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.window.setIgnoreMouseEvents(true, { forward: true });
    this.window.loadFile(join(__dirname, "..", "renderer", "overlay.html"));
    return this.window;
  }
}
