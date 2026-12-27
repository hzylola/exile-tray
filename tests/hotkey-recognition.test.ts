import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_HOTKEY, parseHotkey, shouldRegisterHotkey } from "../src/core/hotkey.js";
import { recognizeRewardImage } from "../src/core/recognition/recognize.js";
import { sanitizeSettings } from "../src/core/settings.js";

describe("hotkey policy", () => {
  it("defaults to Ctrl+Shift+Q", () => {
    expect(DEFAULT_HOTKEY).toBe("Ctrl+Shift+Q");
    expect(parseHotkey(DEFAULT_HOTKEY)?.accelerator).toBe("Control+Shift+Q");
    expect(sanitizeSettings({ hotkey: "Ctrl+Q" }).hotkey).toBe("Ctrl+Q");
    expect(sanitizeSettings({ hotkey: "Q" }).hotkey).toBe(DEFAULT_HOTKEY);
  });

  it("registers the swallowing hotkey only while a game is focused", () => {
    expect(shouldRegisterHotkey("poe2", false)).toBe(true);
    expect(shouldRegisterHotkey(null, false)).toBe(false);
    expect(shouldRegisterHotkey("poe1", true)).toBe(false);
  });
});

describe("reward recognition boundary", () => {
  it("reads an image file and reports a read error for a truncated image", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exile-tray-img-"));
    const image = join(dir, "reward.png");
    await writeFile(image, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const result = await recognizeRewardImage({ game: "poe2", imagePath: image });
    expect(result.ready).toBe(true);
    expect(result.status).toBe("error");
    expect(result.items).toEqual([]);
    expect(result.attribution.join(" ")).toContain("Tesseract");
  });
});
