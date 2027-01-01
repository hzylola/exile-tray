import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { altarsCaptureForFrame } from "../src/core/altarsRegion.js";
import { captureBoxToOverlay, cursorToOverlay, hitAltarsBadge } from "../src/core/altarsHover.js";
import { emptyAutoWatch, noteAltarsPress } from "../src/core/autoWatch.js";
import { classifyRaster } from "../src/core/router.js";
import { decodeImage } from "../src/core/recognition/image.js";
import { gridFromFavoursChrome } from "../src/core/recognition/altars/favoursChrome.js";
import { locateFavoursGrid } from "../src/core/recognition/altars/grid.js";
import { scanRitualImage } from "../src/core/recognition/altars/scan.js";
import { favoursCues } from "../src/core/windowCues.js";
import { pointInRect, rerollButtonRect } from "../src/core/rerollButton.js";
import { PriceLine } from "../src/core/prices/types.js";

const FRIEND = "/cursor/stores/self/inputs-0.5/debug-059-friend";
const PRICES = "/tmp/ninja-live/poe2-prices.json";
const ICONS = "/tmp/ritual-cache/png";

function prices(): PriceLine[] {
  return (JSON.parse(readFileSync(PRICES, "utf8")) as { lines: PriceLine[] }).lines;
}

describe("0.5.10 look-alike omens", () => {
  it("reads the yellow Sinistral Exaltation that 0.5.9 priced as Sinistral Erasure", async () => {
    for (const name of ["img7.png", "img8.png"]) {
      const path = `${FRIEND}/${name}`;
      expect(existsSync(path), path).toBe(true);
      const scan = await scanRitualImage(readFileSync(path), { prices: prices(), iconDir: ICONS, displayCurrency: "ecd" });
      const cell = scan.items.find((item) => item.column === 0 && item.row === 4);
      expect(cell?.name, name).toBe("Omen of Sinistral Exaltation");
      expect(cell?.name, name).not.toBe("Omen of Sinistral Erasure");
      expect(cell?.priceText, name).not.toContain("div");
      expect(scan.items.some((item) => item.name === "Omen of Sinistral Erasure"), name).toBe(false);
    }
  }, 60000);
});

describe("0.5.10 zero rerolls", () => {
  it("anchors Favours and prices the rewards when the reroll button is gray", async () => {
    for (const name of ["img1.png", "img3.png"]) {
      const path = `${FRIEND}/${name}`;
      const bytes = readFileSync(path);
      const image = decodeImage(bytes);
      expect(favoursCues(image).open, name).toBe(true);
      expect(gridFromFavoursChrome(image), name).toBeTruthy();
      expect(altarsCaptureForFrame(image, null), name).toBeTruthy();
      expect(classifyRaster(image).kind, name).toBe("altars");
      const scan = await scanRitualImage(bytes, { prices: prices(), iconDir: ICONS, displayCurrency: "ecd" });
      expect(scan.found, name).toBe(true);
      expect(scan.items.length, name).toBeGreaterThan(0);
      expect(scan.items.every((item) => item.name && item.priceText && item.priceText !== "?"), name).toBe(true);
    }
  }, 60000);

  it("does not open the existing false-trigger fixtures", () => {
    for (const path of [
      "/cursor/stores/self/inputs-0.5/auto-bug8-false-trigger-map.png",
      "/cursor/stores/self/inputs-0.5/auto-051-bug2-false-trigger-map.png",
      "/cursor/stores/self/inputs-0.5/01-options.png",
    ]) {
      const image = decodeImage(readFileSync(path));
      expect(favoursCues(image).open, path).toBe(false);
      expect(gridFromFavoursChrome(image), path).toBeNull();
      expect(classifyRaster(image).kind, path).not.toBe("altars");
    }
  });
});

describe("0.5.10 reroll click", () => {
  it("covers the reroll button on the friend crop and the work fixture", () => {
    const shots = [
      { path: `${FRIEND}/img6.png`, point: { x: 160, y: 95 }, tribute: { x: 230, y: 95 } },
      { path: "/tmp/ritual-full/ritual-3.png", point: { x: 952, y: 290 }, tribute: { x: 1100, y: 290 } },
    ];
    for (const shot of shots) {
      const image = decodeImage(readFileSync(shot.path));
      const grid = locateFavoursGrid(image);
      expect(grid, shot.path).toBeTruthy();
      const button = rerollButtonRect(grid!);
      expect(pointInRect(shot.point.x, shot.point.y, button), shot.path).toBe(true);
      expect(pointInRect(shot.tribute.x, shot.tribute.y, button), shot.path).toBe(false);
    }
  });

  it("queues a reroll when the click lands during a scan", () => {
    const grid = { x: 306, y: 266, cell: 52.5, columns: 12, rows: 10, score: 1 };
    const button = rerollButtonRect(grid);
    const state = { ...emptyAutoWatch(), showing: "altars" as const, openedAt: 1000 };
    const queued = noteAltarsPress(
      state,
      { left: true, leftPressed: true, x: button.x + 8, y: button.y + 8, focused: true, now: 1100 },
      grid,
      { x: 0, y: 0 },
      true,
    );
    expect(queued.reroll).toBe(false);
    expect(queued.state.rerollQueued).toBe(true);
  });
});

describe("0.5.10 Altars badge hover", () => {
  it("maps a physical cursor into overlay coordinates with DPI scaling", () => {
    const point = cursorToOverlay({ x: 1000, y: 560 }, { x: 100, y: 50, width: 1920, height: 1080 }, 1.5);
    expect(point.x).toBeCloseTo(600);
    expect(point.y).toBeCloseTo(340);
    const box = captureBoxToOverlay(
      { x: 10, y: 20, width: 105, height: 158 },
      { x: 225, y: 125, width: 852, height: 806 },
      { x: 0, y: 0, width: 1920, height: 1080 },
      1.5,
    );
    expect(box.x).toBeCloseTo((225 + 10) / 1.5);
    expect(box.y).toBeCloseTo((125 + 20) / 1.5);
    expect(box.width).toBeCloseTo(70);
    expect(box.height).toBeCloseTo(158 / 1.5);
  });

  it("hits every cell of a multi-cell item and the badge, and ignores a neighbour", () => {
    const targets = [{
      index: 2,
      footprint: { x: 100, y: 200, width: 105, height: 158 },
      badge: { x: 120, y: 330, width: 64, height: 22 },
    }];
    expect(hitAltarsBadge({ x: 110, y: 210 }, targets)).toBe(2);
    expect(hitAltarsBadge({ x: 190, y: 340 }, targets)).toBe(2);
    expect(hitAltarsBadge({ x: 150, y: 340 }, targets)).toBe(2);
    expect(hitAltarsBadge({ x: 220, y: 210 }, targets)).toBeNull();
    expect(hitAltarsBadge({ x: 150, y: 370 }, targets)).toBeNull();
  });

  it("changes badge opacity in place without moving or showing the overlay", () => {
    const overlay = readFileSync(new URL("../src/main/overlay.ts", import.meta.url), "utf8");
    const fade = overlay.slice(overlay.indexOf("noteAltarsCursor"), overlay.indexOf("altarsHoverActive"));
    expect(fade).toContain("overlay:fade");
    expect(fade).not.toContain("setBounds");
    expect(fade).not.toContain("showInactive");
    expect(fade).not.toContain("setAlwaysOnTop");
    const renderer = readFileSync(new URL("../src/renderer/overlay.js", import.meta.url), "utf8");
    expect(renderer).toContain("opacity = mine ? \"0.3\" : \"1\"");
    expect(renderer).toContain("applyBadgeFade(fadedBadge)");
    expect(renderer).toContain("if (!payload || payload.clear || payload.scanning) fadedBadge = null;");
    const poll = readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8");
    expect(poll).toContain("if (overlay?.altarsHoverActive()) overlay.noteAltarsCursor(keys.x, keys.y);");
    expect(poll).toContain("overlay?.altarsHoverActive() || watchState.lastKind === \"altars\" ? 40 : 80");
    expect(fade).toContain("if (hit === this.fadedBadge && hit == null) return;");
  });
});

describe("0.5.10 uncertain badge and Altars debug lines", () => {
  it("marks the img3 Amelioration look-alike without a trailing question mark", async () => {
    const scan = await scanRitualImage(readFileSync(`${FRIEND}/img3.png`), { prices: prices(), iconDir: ICONS, displayCurrency: "ecd" });
    const cell = scan.items.find((item) => item.column === 0 && item.row === 4);
    expect(cell?.name).toBe("Omen of Amelioration");
    expect(cell?.priceText).toBe("2.9 chaos");
    expect(cell?.priceText).not.toContain("?");
    expect(cell?.lookalikeUncertain).toBe(true);
    expect(scan.badges.find((badge) => badge.priceText === "2.9 chaos")?.lookalikeUncertain).toBe(true);
    const renderer = readFileSync(new URL("../src/renderer/overlay.js", import.meta.url), "utf8");
    const css = readFileSync(new URL("../src/renderer/overlay.css", import.meta.url), "utf8");
    expect(renderer).toContain("uncertain-chip-c");
    expect(renderer).toContain("badge.lookalikeUncertain");
    expect(css).toContain("#ff3df2");
    expect(css).not.toContain("animation");
  });

  it("formats one Altars debug line per detected cell and stays off when debugging is off", async () => {
    const { altarsDebugEnabled, formatAltarsDebugLines } = await import("../src/core/recognition/altars/scan.js");
    expect(altarsDebugEnabled(false, false)).toBe(false);
    expect(altarsDebugEnabled(true, false)).toBe(true);
    expect(altarsDebugEnabled(false, true)).toBe(true);
    const scan = await scanRitualImage(readFileSync(`${FRIEND}/img3.png`), { prices: prices(), iconDir: ICONS, displayCurrency: "ecd" });
    const lines = formatAltarsDebugLines(scan.items);
    expect(lines).toHaveLength(scan.items.length);
    const amelioration = lines.find((line) => line.startsWith("altars 0,4 "));
    expect(amelioration).toContain("1x1");
    expect(amelioration).toContain("Omen of Amelioration");
    expect(amelioration).toContain("score ");
    expect(amelioration).toContain("margin ");
    expect(amelioration).toContain("deferred ");
    expect(amelioration).toContain("nudge ");
    expect(amelioration).toContain("runner-up ");
    expect(amelioration).toContain("lookalike uncertain-cheaper");
    expect(amelioration).toContain("price 2.9 chaos");
    const source = readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8");
    expect(source).toContain("altarsDebugEnabled(settings.debugShot, debugRecorder.active)");
    expect(source).toContain("(settings.debugShot && pendingShotFrame) || debugRecorder.active");
    const shot = readFileSync(new URL("../src/core/stateShot.ts", import.meta.url), "utf8");
    expect(shot).toContain("scan.altarsDebug");
    const { formatLastScan } = await import("../src/core/stateShot.js");
    const report = formatLastScan({
      at: "2027-01-01T00:00:00.000Z",
      frame: Buffer.alloc(0),
      route: "altars",
      reason: "Ritual",
      changeDistance: null,
      rows: ["Omen of Amelioration 2.9 chaos"],
      recommendation: null,
      decision: "drew",
      overlayVisible: true,
      timings: {},
      stalls: [],
      badges: [],
      imageWidth: 1920,
      imageHeight: 1080,
      altarsDebug: lines,
    }, "0.5.10");
    expect(report).toContain(amelioration);
    const quiet = formatLastScan({
      at: "2027-01-01T00:00:00.000Z",
      frame: Buffer.alloc(0),
      route: "altars",
      reason: "Ritual",
      changeDistance: null,
      rows: [],
      recommendation: null,
      decision: "drew",
      overlayVisible: true,
      timings: {},
      stalls: [],
      badges: [],
      imageWidth: 1920,
      imageHeight: 1080,
      altarsDebug: [],
    }, "0.5.10");
    expect(quiet).not.toContain("altars 0,4 ");
    const suspicious = formatAltarsDebugLines([{
      column: 3,
      row: 2,
      width: 1,
      height: 1,
      name: null,
      quantity: 1,
      score: 0,
      margin: 0,
      uncertain: true,
      deferred: false,
      priceText: "?",
      box: { x: 0, y: 0, width: 52, height: 52 },
      lookalikeUncertain: false,
      nudged: false,
      rejectedNudge: false,
      runnerUp: null,
      runnerUpScore: null,
      suspicious: true,
    }]);
    expect(suspicious[0]).toContain("altars 3,2 1x1 none");
    expect(suspicious[0]).toContain("price ? suspicious yes");
    const preview = readFileSync(new URL("../src/core/recognition/altars/preview.ts", import.meta.url), "utf8");
    expect(preview).toContain("lookalikeUncertain: badge.lookalikeUncertain");
    expect(preview).toContain("onFade() {}");
  }, 60000);
});
