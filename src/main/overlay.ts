import { BrowserWindow, ipcMain, screen } from "electron";
import { join } from "node:path";
import { OverlayPaintGate } from "../core/overlayPaint.js";
import { ScanResult } from "../core/recognition/scan.js";
import { logEvent } from "./appLog.js";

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
  placement?: string | null;
  fitWidth?: number | null;
  recommended?: boolean;
  rumour?: boolean;
};

export class PriceOverlay {
  private window: BrowserWindow | null = null;
  private hideTimer: NodeJS.Timeout | null = null;
  private hiddenHandler: (() => void) | null = null;
  private suppressHidden = false;
  private shown = false;
  private nativeReady = false;
  private topmostAsserts = 0;
  private gameWasFocused = false;
  private pendingTopmost = false;
  private placed: CaptureRect | null = null;
  lastDrawBlockMs = 0;
  private sessionSource: () => number | null = () => null;
  private readonly paint = new OverlayPaintGate();
  private listening = false;

  setSessionSource(source: () => number | null): void {
    this.sessionSource = source;
  }

  /** Logical overlay content. The native window stays shown while empty. */
  visible(): boolean {
    return this.shown;
  }

  hide(): void {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    const wasVisible = this.shown;
    this.shown = false;
    this.paint.cancel();
    this.clearContent();
    this.log("hide");
    if (wasVisible && !this.suppressHidden) this.hiddenHandler?.();
  }

  async hideForCapture(): Promise<void> {
    // Capture reads the game window, so the overlay can stay shown. Clear the
    // badges only when a caller still asks for a clean frame.
    this.suppressHidden = true;
    const hadContent = this.shown;
    this.hide();
    this.suppressHidden = false;
    if (!hadContent) return;
    await this.waitForClearPaint();
  }

  prepare(): void {
    const window = this.ensureWindow();
    this.keepNativeShown(window);
  }

  showScanning(capture?: CaptureRect | null): void {
    const window = this.ensureWindow();
    if (capture) this.placeOnCapture(window, capture);
    else this.placeOnCursorDisplay(window);
    this.present(window, {
      scanning: true,
      found: true,
      status: null,
      badges: [],
    }, "scanning");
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
    this.present(window, {
      scanning: true,
      imageWidth,
      imageHeight,
      found: true,
      status: null,
      badges: badges.map((badge) => ({ ...badge, detail: null })),
    }, "progress");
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
        detail: null,
        tier: badge.tier,
        low: badge.low,
        high: badge.high,
        trend: badge.trend,
        sizePx: badge.sizePx,
        label: badge.label,
        placement: "placement" in badge ? (badge as { placement?: string | null }).placement ?? null : null,
        fitWidth: "fitWidth" in badge ? (badge as { fitWidth?: number | null }).fitWidth ?? null : null,
        recommended: "recommended" in badge ? Boolean((badge as { recommended?: boolean }).recommended) : false,
        rumour: "rumour" in badge ? Boolean((badge as { rumour?: boolean }).rumour) : false,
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
    this.present(window, {
      scanning: false,
      imageWidth,
      imageHeight,
      found,
      status,
      badges: badges.map((badge) => ({ ...badge, detail: null })),
    }, "badges");
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = null;
    // Automatic mode keeps the badges up until the window closes or changes.
    if (timeoutSeconds > 0) this.hideTimer = setTimeout(() => this.hide(), Math.max(3, timeoutSeconds) * 1000);
  }

  /** Small target name. Existing badges stay on screen. */
  showTarget(capture: CaptureRect | null, name: string): void {
    const window = this.ensureWindow();
    if (capture) this.placeOnCapture(window, capture);
    this.shown = true;
    this.keepNativeShown(window);
    const paintId = this.paint.nextFrame();
    window.webContents.send("overlay:update", { hint: name, keepBadges: true, paintId });
    this.log(`hint ${name}`);
  }

  clearTarget(): void {
    if (!this.window || this.window.isDestroyed() || !this.shown) return;
    const paintId = this.paint.nextFrame();
    this.window.webContents.send("overlay:update", { hint: null, keepBadges: true, paintId });
  }

  showStatus(message: string, timeoutSeconds: number): void {
    const point = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(point);
    const window = this.ensureWindow();
    this.placeOnCursorDisplay(window);
    this.present(window, {
      scanning: false,
      imageWidth: display.bounds.width,
      imageHeight: display.bounds.height,
      found: false,
      status: message,
      badges: [],
    }, "status");
    this.reassertTopmost();
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.hide(), Math.max(3, timeoutSeconds) * 1000);
  }

  destroy(): void {
    this.hide();
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = null;
  }

  private present(window: BrowserWindow, payload: Record<string, unknown>, kind: string): void {
    const started = performance.now();
    this.shown = true;
    this.keepNativeShown(window);
    const paintId = this.paint.nextFrame();
    window.webContents.send("overlay:update", { ...payload, paintId });
    this.lastDrawBlockMs = performance.now() - started;
    this.log(`show ${kind}`);
  }

  private clearContent(): void {
    if (!this.window || this.window.isDestroyed()) return;
    const paintId = this.paint.nextFrame();
    this.window.webContents.send("overlay:update", {
      clear: true,
      scanning: false,
      found: false,
      status: null,
      badges: [],
      paintId,
    });
    this.keepNativeShown(this.window);
  }

  private async waitForClearPaint(): Promise<void> {
    const paintId = this.paint.nextFrame();
    if (this.window && !this.window.isDestroyed()) {
      this.window.webContents.send("overlay:update", {
        clear: true,
        scanning: false,
        found: false,
        status: null,
        badges: [],
        paintId,
      });
    }
    await this.paint.waitFor(paintId);
    this.log("capture-clear painted");
  }

  private keepNativeShown(window: BrowserWindow): void {
    if (window.isDestroyed()) return;
    if (!this.nativeReady) {
      // Configure the overlay once. Later draws only send content over IPC.
      window.setIgnoreMouseEvents(true, { forward: true });
      window.setAlwaysOnTop(true, "screen-saver");
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      window.setFocusable(false);
      if (!window.isVisible()) window.showInactive();
      this.nativeReady = true;
      this.topmostAsserts = 1;
    }
  }

  /** Re-assert topmost without activating the overlay. Never calls focus(). */
  reassertTopmost(): void {
    const window = this.window;
    if (!window || window.isDestroyed()) return;
    window.setAlwaysOnTop(true, "screen-saver");
    window.moveTop();
    if (!window.isVisible()) window.showInactive();
    this.topmostAsserts += 1;
    this.log("topmost reasserted");
  }

  noteGameFocus(focused: boolean): void {
    if (focused && !this.gameWasFocused) {
      this.log("game focus regained");
      this.reassertTopmost();
      this.pendingTopmost = true;
    } else if (!focused && this.gameWasFocused) {
      this.log("game focus lost");
    }
    this.gameWasFocused = focused;
  }

  /** Cheap z-order check before a draw. One extra topmost assert if the game covered the overlay. */
  ensureAboveGame(above: boolean): void {
    if (above && !this.pendingTopmost) return;
    this.reassertTopmost();
    this.pendingTopmost = false;
  }

  nativeHandle(): string | null {
    const window = this.window;
    if (!window || window.isDestroyed()) return null;
    const handle = window.getNativeWindowHandle();
    if (handle.length >= 8) return handle.readBigUInt64LE(0).toString();
    return handle.readUInt32LE(0).toString();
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
      backgroundColor: "#00000000",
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
    this.window.webContents.once("did-finish-load", () => {
      if (this.window && !this.window.isDestroyed()) this.keepNativeShown(this.window);
    });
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
    const next = {
      x: Math.round(dip.x),
      y: Math.round(dip.y),
      width: Math.round(dip.width),
      height: Math.round(dip.height),
    };
    if (this.placed && this.placed.x === next.x && this.placed.y === next.y && this.placed.width === next.width && this.placed.height === next.height) {
      return;
    }
    this.placed = next;
    window.setBounds(next);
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

  private log(event: string): void {
    const session = this.sessionSource();
    logEvent(`overlay ${event} session ${session ?? "-"}`);
  }
}
