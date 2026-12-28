import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OverlayPaintGate } from "../src/core/overlayPaint.js";
import { ScanSessionGate, workerMessageMatches } from "../src/core/scanSession.js";

describe("overlapping scan sessions", () => {
  it("ignores the previous scan after a dismiss and a new hotkey press", async () => {
    const sessions = new ScanSessionGate();
    const drawn: string[] = [];

    const first = sessions.begin();
    const firstHandler = sessions.storage.run(first, async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      if (sessions.canDraw(sessions.callerSession())) drawn.push("old");
      return sessions.finish(first);
    });

    sessions.dismiss();
    const second = sessions.begin();
    const secondDrew = await sessions.storage.run(second, async () => {
      if (sessions.canDraw(sessions.callerSession())) drawn.push("new");
      return true;
    });

    expect(await firstHandler).toBe(false);
    expect(secondDrew).toBe(true);
    expect(sessions.isCurrent(second)).toBe(true);
    expect(sessions.isLive()).toBe(true);
    expect(drawn).toEqual(["new"]);
    expect(workerMessageMatches(1, 2)).toBe(false);
    expect(workerMessageMatches(2, 2)).toBe(true);
  });
});

describe("overlay paint", () => {
  it("shows a hidden window only after the new frame is painted, and updates a visible one in place", async () => {
    const gate = new OverlayPaintGate();
    const events: string[] = [];
    const hidden = new Promise<void>(() => undefined);

    const first = gate.nextFrame();
    events.push(`send:${first}`);
    const firstReady = gate.whenReady(first, false, () => hidden);
    gate.ack(first);
    expect(await firstReady).toBe("show");
    events.push(`show:${first}`);

    const progress = gate.nextFrame();
    events.push(`send:${progress}`);
    expect(await gate.whenReady(progress, true, () => hidden)).toBe("update");

    gate.cancel();
    const stale = gate.nextFrame();
    const staleReady = gate.whenReady(stale, false, () => hidden);
    gate.cancel();
    expect(await staleReady).toBe("stale");

    expect(events).toEqual([`send:${first}`, `show:${first}`, `send:${progress}`]);
  });

  it("shows after the fallback when the renderer does not ack", async () => {
    const gate = new OverlayPaintGate();
    const id = gate.nextFrame();
    const decision = await gate.whenReady(id, false, (ms) => new Promise((resolve) => setTimeout(resolve, ms)), 20);
    expect(decision).toBe("show");
  });

  it("sends the new overlay frame before showing the window", () => {
    const overlay = readFileSync(new URL("../src/main/overlay.ts", import.meta.url), "utf8");
    const renderer = readFileSync(new URL("../src/renderer/overlay.js", import.meta.url), "utf8");
    const preload = readFileSync(new URL("../src/main/overlayPreload.ts", import.meta.url), "utf8");
    expect(overlay).toContain("clear: true");
    expect(overlay).toContain("backgroundThrottling: false");
    expect(overlay).toContain("setBackgroundThrottling(false)");
    expect(overlay.indexOf('webContents.send("overlay:update"')).toBeLessThan(overlay.indexOf("showInactive()"));
    expect(overlay).toContain("whenReady");
    expect(renderer).toContain("requestAnimationFrame");
    expect(renderer).toContain("exileOverlay.painted");
    expect(preload).toContain("overlay:painted");
  });
});
