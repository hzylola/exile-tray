import { BrowserWindow, ipcMain, screen } from "electron";
import { join } from "node:path";
import { OverlayPaintGate } from "../core/overlayPaint.js";
import { ScanResult } from "../core/recognition/scan.js";

export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type OverlayBadge = {
  x: number;
  y: number;
  priceText: string;
  detail?: string | null;
  tier?: string | null;
  placeholder?: boolean;
  low?: { text: string; tier: string } | null;
  high?: { text: string; tier: string } | null;
  trend?: string | null;
  sizePx?: number | null;
  label?: string | null;
};

export class PriceOverlay {
  private window: BrowserWindow | null = null;
  private hideTimer: NodeJS.Timeout | null = null;
  private hiddenHandler: (() => void) | null = null;
  private suppressHidden = false;
  private awaitingShow = false;
  private readonly paint = new OverlayPaintGate();
  private listening = false;

  visible(): boolean {
    return this.awaitingShow || this.windowVisible();
  }

  hide(): void {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    const wasVisible = this.visible();
    this.awaitingShow = false;
    this.paint.cancel();
    if (this.window && !this.window.isDestroyed()) {
      this.window.webContents.send("overlay:update", {
        clear: true,
        scanning: false,
        found: false,
        status: null,
        badges: [],
      });
      this.window.hide();
    }
    if (wasVisible && !this.suppressHidden) this.hiddenHandler?.();
  }

  hideForCapture(): void {
    this.suppressHidden = true;
    this.hide();
    this.suppressHidden = false;
  }

  prepare(): void {
    this.ensureWindow();
  }

  showScanning(capture?: CaptureRect | null): void {
    const window = this.ensureWindow();
    if (capture) this.placeOnCapture(window, capture);
    else this.placeOnCursorDisplay(window);
    void this.present(window, {
      scanning: true,
      found: true,
      status: null,
      badges: [],
    });
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }

  showProgress(
    capture: CaptureRect,
    imageWidth: number,
    imageHeight: number,
    badges: OverlayBadge[],
  ): void {
    const window = this.ensureWindow();
    this.placeOnCapture(window, capture);
    void this.present(window, {
      scanning: true,
      imageWidth,
      imageHeight,
      found: true,
      status: null,
      badges,
    });
  }

  onHidden(handler: () => void): void {
    this.hiddenHandler = handler;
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
        tier: badge.tier,
        low: badge.low,
        high: badge.high,
        trend: badge.trend,
        sizePx: badge.sizePx,
        label: badge.label,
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
    badges: OverlayBadge[],
    timeoutSeconds: number,
  ): void {
    const window = this.ensureWindow();
    this.placeOnCapture(window, capture);
    void this.present(window, {
      scanning: false,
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
    const window = this.ensureWindow();
    this.placeOnCursorDisplay(window);
    void this.present(window, {
      scanning: false,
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

  private windowVisible(): boolean {
    return Boolean(this.window && !this.window.isDestroyed() && this.window.isVisible());
  }

  private async present(window: BrowserWindow, payload: Record<string, unknown>): Promise<void> {
    const paintId = this.paint.nextFrame();
    const alreadyVisible = this.windowVisible();
    if (!alreadyVisible) this.awaitingShow = true;
    await this.ensureLoaded(window);
    if (!this.paint.isLatest(paintId) || window.isDestroyed()) return;
    window.setIgnoreMouseEvents(true, { forward: true });
    window.webContents.send("overlay:update", { ...payload, paintId });
    const decision = await this.paint.whenReady(paintId, alreadyVisible);
    if (decision !== "show" || !this.paint.isLatest(paintId) || window.isDestroyed()) return;
    this.awaitingShow = false;
    if (!window.isVisible()) window.showInactive();
  }

  private ensureLoaded(window: BrowserWindow): Promise<void> {
    if (!window.webContents.isLoading()) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => resolve();
      window.webContents.once("did-finish-load", done);
      window.webContents.once("did-fail-load", done);
    });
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
        backgroundThrottling: false,
      },
    });
    this.window.webContents.setBackgroundThrottling(false);
    this.window.setAlwaysOnTop(true, "screen-saver");
    this.window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.window.setIgnoreMouseEvents(true, { forward: true });
    this.window.loadFile(join(__dirname, "..", "renderer", "overlay.html"));
    if (!this.listening) {
      this.listening = true;
      ipcMain.on("overlay:painted", (event, paintId: unknown) => {
        if (!this.window || event.sender !== this.window.webContents) return;
        if (typeof paintId === "number") this.paint.ack(paintId);
      });
    }
    return this.window;
  }

  private placeOnCapture(window: BrowserWindow, capture: CaptureRect): void {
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
  }

  private placeOnCursorDisplay(window: BrowserWindow): void {
    const point = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(point);
    window.setBounds({
      x: Math.round(display.bounds.x),
      y: Math.round(display.bounds.y),
      width: Math.round(display.bounds.width),
      height: Math.round(display.bounds.height),
    });
  }
}
