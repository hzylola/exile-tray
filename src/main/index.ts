import {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  ipcMain,
  dialog,
  globalShortcut,
  shell,
} from "electron";
import { fork, spawn, ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, createWriteStream, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { decideCheckerActions } from "../core/checkerManager.js";
import { detectGames } from "../core/games.js";
import { checkerRestartBusy, quitChecker, restartChecker, CheckerRuntime } from "../core/checkers/restart.js";
import { CHECKERS, pickOfficialSetup, ReleaseAsset } from "../core/checkers.js";
import { settingsLeagueMessage } from "../core/checkers/trayActions.js";
import { parseHotkey, shouldRegisterHotkey, validateHotkey } from "../core/hotkey.js";
import { emptyPluginState } from "../core/plugins/state.js";
import { PluginHost, TrayMenuItem } from "../core/plugins/types.js";
import { bookUpdatedAt, mergePriceSnapshot, normalizeSnapshot } from "../core/prices/snapshot.js";
import { reparseSnapshotFromCache, snapshotNeedsChangeData } from "../core/prices/reparse.js";
import { scanNeedsPriceRefresh } from "../core/prices/refreshPolicy.js";
import { recognizeRewardImage } from "../core/recognition/recognize.js";
import { createTesseractEngine } from "../core/recognition/ocr.js";
import { ScanProgress, ScanResult } from "../core/recognition/scan.js";
import { applyRecommendation, recommendSettingsFrom } from "../core/applyRecommend.js";
import { nextWatchState, RouteDecision, WatchState } from "../core/router.js";
import { decodeImage, encodePng, strokeRect } from "../core/recognition/image.js";
import { LogbookScanResult } from "../core/recognition/logbook.js";
import { lockMatchesWindow, RegionLock, scaleRect } from "../core/regionLock.js";
import { DrawnScan, expeditionDrawn, logbookDrawn, ritualDrawn, sameDrawnResult } from "../core/scanDraw.js";
import { RitualScanResult } from "../core/recognition/altars/scan.js";
import { cacheRitualIcons } from "../core/recognition/altars/iconCache.js";
import { ScanSessionGate, workerMessageMatches } from "../core/scanSession.js";
import { migrateLoadedSettings, sanitizeSettings, userAgent, AppSettings } from "../core/settings.js";
import { clickDismissStart, noteOverlayClick, ClickDismissState } from "../core/overlayDismiss.js";
import { buildTrayMenuModel, TrayMenuNode } from "../core/trayMenu.js";
import { GGG_DISCLAIMER, GameId } from "../core/types.js";
import { PriceLine, PriceSnapshot } from "../core/prices/types.js";
import { createBuiltinPlugins } from "../plugins/builtins.js";
import { AppUpdater } from "./appUpdater.js";
import { PluginCatalogService } from "./pluginCatalog.js";
import { CATALOG_MANIFESTS } from "../core/plugins/state.js";
import { captureGameWindow, captureScriptPath, escapeIsDown, escapeScriptPath, hostScriptPath, WindowsHost } from "./capture.js";
import { initAppLog, logEvent } from "./appLog.js";
import { formatScanLog, saveFailedCapture } from "./scanDiagnostics.js";
import { checkerPidAlive, findCheckerBrowserUrl, officialConfigDir, officialOverlayKey, readCheckerListenInfo, sendCheckerQuit, terminateCheckerTree, verifiedPortFromListen } from "./checkerBridge.js";
import { CheckerLocator, locateScriptPath } from "./checkerLocate.js";
import { PriceOverlay } from "./overlay.js";
import { loadPluginState, PluginRuntime } from "./pluginRuntime.js";
import { WindowsAdapter, watcherScriptPath } from "./windowsAdapter.js";

const VERSION = app.getVersion();

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let adapter: WindowsAdapter | null = null;
let worker: ChildProcess | null = null;
let scanWorker: ChildProcess | null = null;
let watchWorker: ChildProcess | null = null;
let watchRequestId = 0;
let overlay: PriceOverlay | null = null;
let plugins: PluginRuntime | null = null;
let catalog: PluginCatalogService | null = null;
let updater: AppUpdater | null = null;
let locator: CheckerLocator | null = null;
let scanBusy = false;
let scanLive = false;
let scanDismissed = false;
let scanJobs = 0;
let scanWorkerRestartPending = false;
const CAPTURE_SETTLE_MS = 80;
let scanEpoch = 0;
let scanRequestId = 0;
const scanSessions = new ScanSessionGate();
const pendingScanRejects = new Set<(error: Error) => void>();
const heldQuit = { poe1: false, poe2: false };
let activeCapture: { x: number; y: number; width: number; height: number; path: string; title: string } | null = null;
const ritualPresentCache = new Map<string, boolean>();
let progressImage = { width: 1, height: 1 };
let progressSlots: Array<{ x: number; y: number; priceText: string; detail?: string | null; tier?: string | null; placeholder?: boolean; low?: { text: string; tier: string } | null; high?: { text: string; tier: string } | null; trend?: string | null; sizePx?: number | null; label?: string | null } | null> = [];
let escapeTimer: NodeJS.Timeout | null = null;
let windowsHost: WindowsHost | null = null;
let clickDismiss: ClickDismissState = { ignoreHeld: false };
let dismissPollBusy = false;
let settings: AppSettings;
let prices: PriceSnapshot | null = null;
let priceError: string | null = null;
let priceBusy = false;
let registeredHotkey: string | null = null;
let registeredHotkeys: string[] = [];
let activeRoute: string | null = null;
let watchState: WatchState = { misses: 0, lastHash: null, lastKind: "none", showing: false };
let watchBusy = false;
let watchTimer: NodeJS.Timeout | null = null;
let lastAtlasCheck = 0;
let lastAtlasSeenAt = 0;
let autoOverlay = false;
let lastDebugReport: string[] = [];
let lastPollBlockMs = 0;
let lastDrawBlockMs = 0;
let regionLock: RegionLock | null = null;
let lastDrawn: DrawnScan | null = null;
let lastDrawnCapture: { x: number; y: number; width: number; height: number } | null = null;
let lastDebugBadges: Array<{ anchor: { x: number; y: number }; priceText?: string; sizePx?: number }> = [];
let forceFullDetect = false;
let hotkeyError: string | null = null;
let lastNotice = "";
let hotkeyCaptureUsed = false;
let hotkeyActive = false;
const missingNotified = new Set<GameId>();
const downloads: Partial<Record<GameId, string>> = {};
const startedByUs = new Set<GameId>();
const lastStartAt: Partial<Record<GameId, number>> = {};
const hotkeyHandlers: Array<() => void | Promise<void>> = [];
const pluginHotkeyHandlers = new Map<string, Array<() => void | Promise<void>>>();
const priceWaiters: Array<() => void> = [];
let staleTimer: NodeJS.Timeout | null = null;

function dataDir(): string {
  return app.getPath("userData");
}

function settingsPath(): string {
  return join(dataDir(), "settings.json");
}

function pluginStatePath(): string {
  return join(dataDir(), "plugins.json");
}

function ritualIconDir(): string {
  return join(dataDir(), "ritual-icons");
}

function pluginsDir(): string {
  return join(dataDir(), "plugins");
}

function bundledPluginsDir(): string {
  const packaged = join(app.getAppPath(), "dist", "resources", "bundled-plugins");
  if (existsSync(packaged)) return packaged;
  return join(app.getAppPath(), "resources", "bundled-plugins");
}

function catalogCachePath(): string {
  return join(dataDir(), "plugin-catalog.json");
}

function snapshotPath(): string {
  return join(dataDir(), "prices", "snapshot.json");
}

function loadSettings(): AppSettings {
  try {
    const migrated = migrateLoadedSettings(JSON.parse(readFileSync(settingsPath(), "utf8")));
    settings = migrated.settings;
    if (migrated.persist) saveSettingsFile();
    return settings;
  } catch {
    settings = sanitizeSettings(null);
    return settings;
  }
}

function saveSettingsFile(): void {
  mkdirSync(dataDir(), { recursive: true });
  writeFileSync(settingsPath(), JSON.stringify({ ...settings, displayCurrencyMigrated: true }, null, 2), "utf8");
}

function savePluginState(): void {
  if (!plugins) return;
  mkdirSync(dataDir(), { recursive: true });
  writeFileSync(pluginStatePath(), JSON.stringify(plugins.getState(), null, 2), "utf8");
}

function loadSavedPrices(): void {
  try {
    prices = normalizeSnapshot(JSON.parse(readFileSync(snapshotPath(), "utf8")), settings.ninjaBaseUrl);
  } catch {
    prices = null;
  }
  if (prices) notePricesChanged();
  if (!prices || !snapshotNeedsChangeData(prices)) return;
  try {
    const cache = JSON.parse(readFileSync(join(dataDir(), "prices", "ninja-cache.json"), "utf8")) as { entries?: Record<string, { body?: unknown }> };
    prices = reparseSnapshotFromCache(prices, cache, settings.ninjaBaseUrl);
    savePrices();
  } catch {
    // Older snapshots still load. The next successful refresh fills weekly change.
  }
  if (prices) notePricesChanged();
}

function savePrices(): void {
  if (!prices) return;
  mkdirSync(join(dataDir(), "prices"), { recursive: true });
  writeFileSync(snapshotPath(), JSON.stringify(prices), "utf8");
}

function pluginOn(id: string): boolean {
  if (!plugins) return true;
  return plugins.isActive(id);
}

function resolveCheckerPath(game: GameId): string | null {
  const configured = game === "poe1" ? settings.checkerPathPoe1 : settings.checkerPathPoe2;
  if (configured && existsSync(configured)) return configured;
  return locator?.path(game, adapter?.snapshot().processes ?? []) ?? null;
}

function checkerEnabled(): { poe1: boolean; poe2: boolean } {
  return {
    poe1: pluginOn("awakened-poe-trade"),
    poe2: pluginOn("exiled-exchange-2"),
  };
}

function managedPaths(): { poe1: string | null; poe2: string | null } {
  const enabled = checkerEnabled();
  return {
    poe1: enabled.poe1 ? resolveCheckerPath("poe1") : null,
    poe2: enabled.poe2 ? resolveCheckerPath("poe2") : null,
  };
}

let priceRevision = 0;
let lastBroadcastKey = "";
let lastPriceRevisionSent = -1;

function publicState(includePrices = true) {
  const snapshot = adapter?.snapshot() ?? { windows: [], processes: [], foregroundTitle: null };
  const paths = { poe1: resolveCheckerPath("poe1"), poe2: resolveCheckerPath("poe2") };
  const decision = decideCheckerActions(snapshot, managedPaths(), checkerEnabled(), checkerHold());
  return {
    disclaimer: GGG_DISCLAIMER,
    version: VERSION,
    platform: process.platform,
    settings,
    paths,
    downloads,
    decision,
    prices: includePrices ? prices : undefined,
    priceRevision,
    priceError,
    priceBusy,
    notice: lastNotice,
    hotkeyError,
    startedByUs: [...startedByUs],
    plugins: pluginRecords(),
    pluginsDir: pluginsDir(),
    catalog: catalog?.status() ?? [],
    catalogError: catalog?.lastError ?? null,
  };
}

function pluginRecords() {
  const records = plugins?.records() ?? [];
  const present = new Set(records.map((record) => record.manifest.id));
  for (const manifest of CATALOG_MANIFESTS) {
    if (present.has(manifest.id)) continue;
    const removed = plugins?.choice(manifest.id).removed ?? false;
    records.push({
      manifest,
      status: "removed",
      source: "catalog",
      error: removed ? null : "Not installed.",
    });
  }
  return records;
}

function broadcast(force = false): void {
  const state = publicState(false);
  const games = [];
  if (state.decision.presence.poe1) games.push("PoE 1");
  if (state.decision.presence.poe2) games.push("PoE 2");
  const versionLabel = `Exile Tray ${VERSION}`;
  tray?.setToolTip(games.length ? `${versionLabel} · ${games.join(" + ")}` : versionLabel);
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) return;
  const key = JSON.stringify(state);
  if (force || key !== lastBroadcastKey) {
    lastBroadcastKey = key;
    mainWindow.webContents.send("state:update", state);
  }
  if (force || priceRevision !== lastPriceRevisionSent) {
    lastPriceRevisionSent = priceRevision;
    mainWindow.webContents.send("prices:update", {
      priceRevision,
      prices,
      priceError,
      priceBusy,
    });
  }
}

function notePricesChanged(): void {
  priceRevision += 1;
}

function showWindow(): void {
  if (!mainWindow) createWindow();
  mainWindow?.show();
  mainWindow?.focus();
}

function showOptions(): void {
  showWindow();
  mainWindow?.webContents.send("ui:tab", "options");
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile(join(__dirname, "..", "renderer", "index.html"));
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.on("show", () => broadcast(true));
  mainWindow.on("close", (event) => {
    event.preventDefault();
    mainWindow?.hide();
  });
  mainWindow.on("focus", syncHotkey);
  mainWindow.on("blur", syncHotkey);
}

function createTray(): void {
  const icon = nativeImage.createFromPath(join(__dirname, "..", "resources", "icon.png"));
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
  tray.setToolTip(`Exile Tray ${VERSION}`);
  tray.on("click", showWindow);
  rebuildTray();
}

function rebuildTray(): void {
  if (!tray) return;
  const model = buildTrayMenuModel(plugins?.records() ?? []);
  const extra = plugins?.extraTrayItems() ?? [];
  const template = [
    { label: "Open Exile Tray", click: showWindow },
    { type: "separator" as const },
    ...model.filter((item) => item.id !== "quit").map((item) => toElectronItem(item)),
    ...extra.map((item) => trayItemToElectron(item)),
    { type: "separator" as const },
    {
      label: "Quit",
      click: () => {
        app.exit(0);
      },
    },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function toElectronItem(node: TrayMenuNode): Electron.MenuItemConstructorOptions {
  if (node.submenu) {
    return {
      label: node.label,
      enabled: node.enabled !== false,
      submenu: node.submenu.map((child) => toElectronItem(child)),
    };
  }
  return {
    label: node.label,
    enabled: node.enabled !== false,
    click: () => {
      void onTrayAction(node.id);
    },
  };
}

function trayItemToElectron(item: TrayMenuItem): Electron.MenuItemConstructorOptions {
  if (item.submenu) {
    return {
      label: item.label,
      enabled: item.enabled !== false,
      submenu: item.submenu.map((child) => trayItemToElectron(child)),
    };
  }
  return {
    label: item.label,
    enabled: item.enabled !== false,
    click: item.click,
  };
}

async function onTrayAction(id: string): Promise<void> {
  if (id === "options") {
    showOptions();
    return;
  }
  if (id === "update-prices") {
    requestPrices(["poe1", "poe2"], true);
    return;
  }
  if (id === "check-updates") {
    await updater?.check(true);
    return;
  }
  if (id === "z-trade-expedition") {
    lastNotice = pluginOn("z-trade-expedition")
      ? "Open the Runeshape Combinations panel in Path of Exile 2 and press the hotkey."
      : "Z Trade Expedition is turned off.";
    broadcast();
    return;
  }
  if (id === "z-trade-altars") {
    lastNotice = pluginOn("z-trade-altars")
      ? "Open the Ritual Favours window in Path of Exile 2 and press the hotkey."
      : "Z Trade Altars is turned off.";
    broadcast();
    return;
  }
  const [game, action] = id.split(":") as [GameId | string, string | undefined];
  if ((game === "poe1" || game === "poe2") && action) {
    await runCheckerAction(game, action);
  }
}

async function runCheckerAction(game: GameId, action: string): Promise<void> {
  try {
    if (action === "settings-league") {
      await dialog.showMessageBox({
        title: "Settings",
        message: settingsLeagueMessage(game, officialOverlayKey(game)),
      });
      return;
    }
    if (action === "open-config") {
      const folder = officialConfigDir(game);
      mkdirSync(folder, { recursive: true });
      const opened = await shell.openPath(folder);
      if (opened) throw new Error(opened);
      return;
    }
    if (action === "open-browser") {
      const url = await findCheckerBrowserUrl(game, app.getAppPath());
      await shell.openExternal(url);
      return;
    }
    if (action === "restart") {
      heldQuit[game] = true;
      const result = await restartChecker(checkerStopInput(game));
      if (result === "started") heldQuit[game] = false;
      lastNotice = result === "busy"
        ? `${CHECKERS[game].displayName} is already restarting.`
        : result === "failed"
          ? `${CHECKERS[game].displayName} could not be stopped.`
          : `Restarted ${CHECKERS[game].displayName}.`;
      broadcast();
      return;
    }
    if (action === "quit") {
      heldQuit[game] = true;
      const result = await quitChecker(checkerStopInput(game));
      lastNotice = result === "busy"
        ? `${CHECKERS[game].displayName} is already stopping.`
        : result === "failed"
          ? `${CHECKERS[game].displayName} could not be stopped.`
          : `Quit ${CHECKERS[game].displayName}.`;
      broadcast();
    }
  } catch (error) {
    lastNotice = error instanceof Error ? error.message : String(error);
    broadcast();
  }
}

function startWorker(): void {
  if (worker) return;
  const workerPath = join(__dirname, "priceWorker.js");
  worker = fork(workerPath, [], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  worker.on("message", (message: { type?: string; snapshot?: PriceSnapshot; message?: string }) => {
    if (message.type === "ready") {
      requestPrices(["poe1", "poe2"], true);
    } else if (message.type === "prices" && message.snapshot) {
      prices = mergePriceSnapshot(prices, message.snapshot);
      notePricesChanged();
      priceBusy = false;
      const failed = [...prices.poe1.errors, ...prices.poe2.errors];
      priceError = failed.length && !prices.poe1.lines.length && !prices.poe2.lines.length
        ? failed[0]
        : null;
      if (failed.length && (prices.poe1.lines.length || prices.poe2.lines.length)) {
        lastNotice = "poe.ninja update failed for part of the download. Saved prices were kept where needed.";
      }
      savePrices();
      void cacheRitualIcons(ritualIconDir(), prices.poe2.lines, userAgent(VERSION, settings.contact)).catch(() => {
        // A missed icon stays absent. The next price refresh tries again.
      });
      finishPriceWaiters();
      broadcast();
    } else if (message.type === "error") {
      priceBusy = false;
      priceError = message.message ?? "Price update failed.";
      lastNotice = prices?.poe1.lines.length || prices?.poe2.lines.length
        ? "poe.ninja update failed. Exile Tray is using the prices already saved on this computer."
        : priceError;
      finishPriceWaiters();
      broadcast();
    }
  });
  worker.on("exit", () => {
    worker = null;
    priceBusy = false;
    priceError = "The price module stopped. Checkers are unaffected. It will be started again.";
    finishPriceWaiters();
    broadcast();
    setTimeout(startWorker, 5000);
  });
  worker.send({
    type: "configure",
    config: {
      cacheDir: join(dataDir(), "prices"),
      baseUrl: settings.ninjaBaseUrl,
      userAgent: userAgent(VERSION, settings.contact),
    },
  });
}

function requestPrices(games: GameId[], force: boolean): void {
  if (!worker) startWorker();
  priceBusy = true;
  broadcast();
  worker?.send({
    type: "refresh",
    games,
    force,
    leagues: {
      poe1: settings.leaguePoe1,
      poe2: settings.leaguePoe2,
    },
  });
}

function refreshAndWait(games: GameId[], force: boolean): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve();
    }, 120000);
    priceWaiters.push(() => {
      clearTimeout(timer);
      resolve();
    });
    requestPrices(games, force);
  });
}

function finishPriceWaiters(): void {
  const waiting = priceWaiters.splice(0, priceWaiters.length);
  for (const waiter of waiting) waiter();
}

function scheduleStaleCheck(): void {
  if (staleTimer) clearInterval(staleTimer);
  staleTimer = setInterval(() => {
    const stale: GameId[] = [];
    if (scanNeedsPriceRefresh(bookUpdatedAt(prices, "poe1"), new Date(), settings.priceRefreshHours)) stale.push("poe1");
    if (scanNeedsPriceRefresh(bookUpdatedAt(prices, "poe2"), new Date(), settings.priceRefreshHours)) stale.push("poe2");
    if (stale.length) requestPrices(stale, true);
  }, 15 * 60 * 1000);
}

function syncHotkey(): void {
  const snapshot = adapter?.snapshot();
  const focused = snapshot?.foregroundTitle === "Path of Exile" || snapshot?.foregroundTitle === "Path of Exile 2"
    ? (snapshot.foregroundTitle === "Path of Exile 2" ? "poe2" : "poe1")
    : null;
  const appFocused = Boolean(mainWindow?.isFocused());
  const want = shouldRegisterHotkey(focused, appFocused);
  const wanted = hotkeyRegistrations();
  if (!want || wanted.length === 0) {
    unregisterScanHotkeys();
    return;
  }
  const key = wanted.map((item) => item.accelerator).sort().join("|");
  if (registeredHotkey === key) return;
  unregisterScanHotkeys();
  let ok = true;
  for (const item of wanted) {
    const registered = globalShortcut.register(item.accelerator, item.handler);
    if (registered) registeredHotkeys.push(item.accelerator);
    else ok = false;
  }
  registeredHotkey = ok ? key : null;
  reportHotkeyRegistration(ok);
}

function hotkeyRegistrations(): Array<{ accelerator: string; handler: () => void }> {
  const items: Array<{ accelerator: string; handler: () => void }> = [];
  const expedition = pluginOn("z-trade-expedition") ? parseHotkey(settings.hotkey) : null;
  const altars = pluginOn("z-trade-altars") ? parseHotkey(settings.altarsHotkey) : null;
  if (expedition && altars && expedition.accelerator === altars.accelerator) {
    items.push({ accelerator: expedition.accelerator, handler: () => { void handleHotkey("shared"); } });
  } else {
    if (expedition) items.push({ accelerator: expedition.accelerator, handler: () => { void handleHotkey("expedition"); } });
    if (altars) items.push({ accelerator: altars.accelerator, handler: () => { void handleHotkey("altars"); } });
  }
  if (settings.debugShot) {
    const debug = parseHotkey(settings.debugHotkey);
    if (debug) items.push({ accelerator: debug.accelerator, handler: () => { void handleDebugShot(); } });
  }
  return items;
}

function unregisterScanHotkeys(): void {
  for (const accelerator of registeredHotkeys) globalShortcut.unregister(accelerator);
  registeredHotkeys = [];
  registeredHotkey = null;
}

function reportHotkeyRegistration(ok: boolean): void {
  if (!ok) {
    const message = `${settings.hotkey} could not be registered. Another app may already be using it.`;
    if (hotkeyError !== message) logEvent(message);
    hotkeyError = message;
    return;
  }
  hotkeyError = null;
}

/** Check the shortcut while Options is focused, then release it so typing is not swallowed. */
function probeHotkeyAvailability(): void {
  const parsed = parseHotkey(settings.hotkey);
  if (!parsed) {
    hotkeyError = null;
    return;
  }
  if (registeredHotkeys.includes(parsed.accelerator)) {
    hotkeyError = null;
    return;
  }
  const ok = globalShortcut.register(parsed.accelerator, () => { void handleHotkey("expedition"); });
  if (ok) globalShortcut.unregister(parsed.accelerator);
  reportHotkeyRegistration(ok);
}

async function handleHotkey(source: "expedition" | "altars" | "shared" | "auto" = "shared"): Promise<void> {
  autoOverlay = source === "auto";
  if (source !== "auto" && (overlay?.visible() || scanLive)) {
    dismissScanSession();
    overlay?.hide();
    stopEscapePoll();
    return;
  }
  const session = beginScanSession();
  hotkeyActive = true;
  hotkeyCaptureUsed = false;
  activeRoute = null;
  if (scanJobs > 0) abandonScanWorker();
  try {
    await scanSessions.storage.run(session, async () => {
      if (pluginOn("z-trade-expedition") || pluginOn("z-trade-altars")) {
        const title = adapter?.snapshot().foregroundTitle ?? "";
        if (title === "Path of Exile 2" && scanNeedsPriceRefresh(bookUpdatedAt(prices, "poe2"), new Date(), settings.priceRefreshHours)) {
          lastNotice = "Saved prices are older than the refresh interval. Updating from poe.ninja…";
          overlay?.showScanning(null);
          startEscapePoll();
          broadcast();
          await refreshAndWait(["poe2"], true);
          if (!scanSessions.isCurrent(session)) return;
          await overlay?.hideForCapture();
          await delay(CAPTURE_SETTLE_MS);
        }
      }
      if (!scanSessions.isCurrent(session)) return;
      if (!hotkeyHandlers.length) {
        lastNotice = "No scan plugin is enabled. Install or turn on Z Trade Expedition or Z Trade Altars in Options.";
        showScanStatus(lastNotice);
        broadcast();
      }
      const title = adapter?.snapshot().foregroundTitle ?? "";
      if (title === "Path of Exile 2") {
        const captureStarted = Date.now();
        const imagePath = scanCapturePath(session);
        hotkeyCaptureUsed = true;
        const capture = await captureFocusedWindow(title, imagePath);
        const captureMs = Date.now() - captureStarted;
        const classifyStarted = Date.now();
        const decision = await classifyCapture(capture.path);
        const classifyMs = Date.now() - classifyStarted;
        activeRoute = decision.kind === "none" ? (source === "altars" ? "altars" : "expedition") : decision.kind;
        lastDebugReport = [
          `route: ${decision.kind}`,
          `reason: ${decision.reason}`,
          `captureMs: ${captureMs}`,
          `classifyMs: ${classifyMs}`,
          `source: ${source}`,
        ];
        if (source === "auto" && decision.kind === "none") return;
        if (source === "auto" && decision.kind === "expedition" && !settings.runeshapeAutomatic) return;
        if (source === "auto" && decision.kind === "logbook" && !settings.logbookAutomatic) return;
        if (source === "auto" && decision.kind === "altars" && !settings.altarsAutomatic) return;
        if (decision.kind === "altars" && source === "expedition") activeRoute = "expedition";
        if ((decision.kind === "expedition" || decision.kind === "logbook") && source === "altars") activeRoute = "altars";
      }
      const handlers = handlersForRoute(activeRoute, source);
      for (const handler of handlers) {
        await handler();
      }
    });
  } catch (error) {
    if (!scanSessions.isCurrent(session)) return;
    const message = error instanceof Error ? error.message : String(error);
    lastNotice = message;
    showScanStatus(message, session);
    broadcast();
  } finally {
    if (scanSessions.finish(session)) {
      scanLive = false;
      hotkeyActive = false;
      hotkeyCaptureUsed = false;
    }
  }
}

function handlersForRoute(route: string | null, source: "expedition" | "altars" | "shared" | "auto"): Array<() => void | Promise<void>> {
  if (route === "altars") return pluginHotkeyHandlers.get("z-trade-altars") ?? [];
  if (route === "expedition" || route === "logbook") return pluginHotkeyHandlers.get("z-trade-expedition") ?? [];
  if (source === "altars") return pluginHotkeyHandlers.get("z-trade-altars") ?? hotkeyHandlers;
  if (source === "expedition") return pluginHotkeyHandlers.get("z-trade-expedition") ?? hotkeyHandlers;
  return hotkeyHandlers;
}

function beginScanSession(): number {
  const session = scanSessions.begin();
  scanLive = true;
  scanDismissed = false;
  scanEpoch = session;
  activeCapture = null;
  ritualPresentCache.clear();
  progressSlots = [];
  return session;
}

function dismissScanSession(): void {
  scanSessions.dismiss();
  scanLive = false;
  scanDismissed = true;
  scanEpoch = scanSessions.id();
  if (scanJobs > 0) abandonScanWorker();
}

function currentScanSession(): number | undefined {
  return scanSessions.callerSession();
}

function scanSessionIsCurrent(session: number | undefined): boolean {
  return session != null && scanSessions.canDraw(session);
}

function showScanStatus(message: string, session = currentScanSession()): void {
  if (!scanSessions.canDraw(session)) return;
  if (autoOverlay) {
    logEvent(`automatic scan stayed silent: ${message}`);
    return;
  }
  overlay?.showStatus(message, settings.overlayTimeoutSeconds);
  startEscapePoll();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function applyScanProgress(progress: ScanProgress, session: number): void {
  if (!scanSessions.canDraw(session) || !scanLive || !overlay || !activeCapture) return;
  if (progress.type === "rows") {
    progressImage = { width: progress.imageWidth, height: progress.imageHeight };
    progressSlots = progress.anchors.map((anchor) => ({
      x: anchor.x / progress.imageWidth,
      y: anchor.y / progress.imageHeight,
      priceText: "…",
      placeholder: true,
    }));
  } else if (progress.type === "row") {
    const anchor = progress.badge
      ? {
        x: progress.badge.anchor.x / progressImage.width,
        y: progress.badge.anchor.y / progressImage.height,
        priceText: progress.badge.priceText,
        detail: null,
        tier: progress.badge.tier,
        low: progress.badge.low,
        high: progress.badge.high,
        trend: progress.badge.trend,
        sizePx: progress.badge.sizePx,
        label: progress.badge.label,
      }
      : null;
    progressSlots[progress.index] = anchor;
  }
  overlay.showProgress(
    activeCapture,
    progressImage.width,
    progressImage.height,
    progressSlots.filter((badge): badge is NonNullable<typeof badge> => Boolean(badge)),
  );
}

async function runRewardScan(): Promise<void> {
  if (scanBusy) return;
  scanBusy = true;
  try {
    const snapshot = adapter?.snapshot();
    const title = snapshot?.foregroundTitle ?? "";
    if (title !== "Path of Exile 2") {
      lastNotice = "Runeshape prices are for Path of Exile 2.";
      broadcast();
      return;
    }
    if (scanNeedsPriceRefresh(bookUpdatedAt(prices, "poe2"), new Date(), settings.priceRefreshHours)) {
      lastNotice = "Saved prices are older than the refresh interval. Updating from poe.ninja…";
      overlay?.showScanning(null);
      startEscapePoll();
      broadcast();
      await refreshAndWait(["poe2"], true);
      await overlay?.hideForCapture();
      await delay(CAPTURE_SETTLE_MS);
    }
    const cached = prices?.poe2?.lines ?? [];
    if (!cached.length) {
      lastNotice = priceError
        ? "Prices are not available. The poe.ninja update failed and no saved copy was found."
        : "Prices are not loaded yet.";
      broadcast();
      return;
    }
    const session = currentScanSession() ?? scanSessions.id();
    const imagePath = scanCapturePath(session);
    hotkeyCaptureUsed = true;
    const capture = await captureFocusedWindow(title, imagePath);
    const scan = await scanInWorker(imagePath, cached, settings.displayCurrency, session);
    recordScan(imagePath, scan);
    removeCaptureFile(imagePath);
    if (scanSessions.canDraw(session)) overlay?.show(capture, scan, settings.overlayTimeoutSeconds);
    startEscapePoll();
    lastNotice = scan.found
      ? `Read ${scan.badges.filter((badge) => !badge.label && badge.priceText !== "?").length} priced rewards from the Runeshape panel.`
      : scan.status ?? "Runeshape panel not found";
    broadcast();
  } catch (error) {
    lastNotice = error instanceof Error ? error.message : String(error);
    showScanStatus(lastNotice);
    broadcast();
  } finally {
    scanBusy = false;
  }
}

function recordScan(imagePath: string, scan: ScanResult): void {
  logEvent(formatScanLog(scan));
  if (!scan.found) {
    const saved = saveFailedCapture(dataDir(), imagePath);
    if (saved) logEvent(`Saved the failed capture to ${saved}`);
  }
}

function startScanWorker(): void {
  if (scanWorker) return;
  scanWorker = fork(join(__dirname, "scanWorker.js"), [], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      EXILE_APP_ROOT: app.getAppPath(),
    },
  });
  scanWorker.on("exit", () => {
    scanWorker = null;
  });
}

function restartScanWorker(): void {
  if (scanJobs > 0) {
    scanWorkerRestartPending = true;
    return;
  }
  const child = scanWorker;
  scanWorker = null;
  child?.kill();
  startScanWorker();
}

function scanCapturePath(session: number): string {
  return join(tmpdir(), `exile-tray-scan-${process.pid}-${session}.png`);
}

async function classifyCapture(imagePath: string): Promise<RouteDecision> {
  const probePath = `${imagePath}.probe.png`;
  const source = existsSync(probePath) ? probePath : imagePath;
  try {
    const watched = await watchInWorker(source, "watch");
    return watched.decision;
  } finally {
    removeCaptureFile(probePath);
  }
}

function saveOverlayShot(imagePath: string, overlayPath: string, kind: string): void {
  const image = decodeImage(readFileSync(imagePath));
  const badges = lastDebugBadges;
  for (const badge of badges) {
    const width = Math.max(24, Math.round((badge.priceText?.length ?? 4) * (badge.sizePx ?? 13) * 0.62));
    const height = Math.max(16, (badge.sizePx ?? 13) + 8);
    strokeRect(image, {
      x: Math.round(badge.anchor.x - width / 2),
      y: Math.round(badge.anchor.y - height),
      width,
      height,
    }, [240, 193, 74], 2);
  }
  if (!badges.length && regionLock?.kind === kind) {
    strokeRect(image, regionLock.rect, [120, 180, 240], 2);
  }
  writeFileSync(overlayPath, encodePng(image));
}

function removeCaptureFile(imagePath: string): void {
  try {
    unlinkSync(imagePath);
  } catch {
    // The capture is temporary. A failed scan may already have copied it.
  }
}

function abandonScanWorker(): void {
  const pending = [...pendingScanRejects];
  pendingScanRejects.clear();
  for (const reject of pending) reject(new Error("The previous reward scan was abandoned."));
  const child = scanWorker;
  scanWorker = null;
  scanJobs = 0;
  child?.removeAllListeners();
  child?.kill();
  startScanWorker();
}

function scanInWorker(imagePath: string, priceLines: PriceLine[], displayCurrency: string, session: number): Promise<ScanResult> {
  startScanWorker();
  const child = scanWorker;
  if (!child) return Promise.reject(new Error("The reward reader could not start."));
  const requestId = ++scanRequestId;
  scanJobs += 1;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Reading the reward panel timed out."));
    }, 20000);
    const fail = (error: Error) => {
      cleanup();
      reject(error);
    };
    pendingScanRejects.add(fail);
    const onMessage = (message: { type?: string; requestId?: number; scan?: ScanResult; message?: string; progress?: ScanProgress }) => {
      if (!workerMessageMatches(message.requestId, requestId)) return;
      if (message.type === "scan-progress" && message.progress) {
        applyScanProgress(message.progress, session);
        return;
      }
      if (message.type === "scan-result" && message.scan) {
        cleanup();
        if (!scanSessions.isCurrent(session)) {
          reject(new Error("The previous reward scan was abandoned."));
          return;
        }
        resolve(message.scan);
      } else if (message.type === "scan-error") {
        cleanup();
        reject(new Error(message.message || "The reward reader failed."));
      }
    };
    const onExit = () => {
      cleanup();
      reject(new Error("The reward reader stopped. The tray and price checkers are unaffected."));
    };
    let settled = false;
    const cleanup = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      pendingScanRejects.delete(fail);
      child.off("message", onMessage);
      child.off("exit", onExit);
      scanJobs = Math.max(0, scanJobs - 1);
      if (scanJobs === 0 && scanWorkerRestartPending) {
        scanWorkerRestartPending = false;
        restartScanWorker();
      }
    };
    child.on("message", onMessage);
    child.on("exit", onExit);
    child.send({
      type: "scan",
      requestId,
      imagePath,
      prices: priceLines,
      appRoot: app.getAppPath(),
      displayCurrency,
      pluginRoot: plugins?.pluginFolder("z-trade-expedition") ?? undefined,
      hostVersion: VERSION,
    });
  });
}

function ritualPresentInWorker(imagePath: string, session: number): Promise<boolean> {
  const cached = ritualPresentCache.get(imagePath);
  if (cached != null) return Promise.resolve(cached);
  return ritualWorkerRequest<boolean>(session, {
    type: "ritual-present",
    imagePath,
    appRoot: app.getAppPath(),
  }, (message) => (message.type === "ritual-present-result" ? Boolean(message.present) : null)).then((present) => {
    ritualPresentCache.set(imagePath, present);
    return present;
  });
}

function logbookInWorker(imagePath: string, session: number): Promise<LogbookScanResult> {
  return ritualWorkerRequest<LogbookScanResult>(session, {
    type: "scan-logbook",
    imagePath,
    appRoot: app.getAppPath(),
    rumours: settings.rumours,
  }, (message) => (message.type === "scan-result" && message.scan ? message.scan as LogbookScanResult : null));
}

async function watchGameScreen(): Promise<void> {
  if (watchBusy || scanLive || process.platform !== "win32" || !windowsHost) return;
  const blockStarted = performance.now();
  const title = adapter?.snapshot().foregroundTitle ?? "";
  if (title !== "Path of Exile 2") {
    if (watchState.showing) {
      watchState = nextWatchState(watchState, { kind: "none", atlas: false, elapsedMs: 0, reason: "Game is not focused" }, "");
      if (!watchState.showing) {
        overlay?.hide();
        stopEscapePoll();
        lastDrawn = null;
      }
    }
    lastPollBlockMs = performance.now() - blockStarted;
    return;
  }
  const runeshapeAuto = settings.runeshapeAutomatic && pluginOn("z-trade-expedition");
  const logbookAuto = settings.logbookAutomatic && pluginOn("z-trade-expedition");
  const altarsAuto = settings.altarsAutomatic && pluginOn("z-trade-altars");
  if (!runeshapeAuto && !logbookAuto && !altarsAuto) {
    lastPollBlockMs = performance.now() - blockStarted;
    return;
  }
  watchBusy = true;
  lastPollBlockMs = performance.now() - blockStarted;
  const started = Date.now();
  try {
    const metricsReady = regionLock && !forceFullDetect;
    if (metricsReady && regionLock) {
      const regionPath = join(tmpdir(), `exile-tray-region-${process.pid}.png`);
      const captured = await windowsHost.region(title, regionPath, regionLock.rect);
      const metrics = {
        windowWidth: captured.width,
        windowHeight: captured.height,
        dpiScale: captured.dpiScale ?? 1,
      };
      if (!lockMatchesWindow(regionLock, metrics)) {
        regionLock = null;
        forceFullDetect = true;
      } else {
        const checked = await watchInWorker(regionPath, "region", regionLock.kind);
        removeCaptureFile(regionPath);
        if (checked.matches && checked.hash === watchState.lastHash && watchState.showing) {
          lastDebugReport = [`watchMs: ${Date.now() - started}`, `route: ${regionLock.kind}`, `region: unchanged`, `mainThreadPollMs: ${lastPollBlockMs.toFixed(2)}`];
          return;
        }
        if (!checked.matches) {
          regionLock = null;
          forceFullDetect = true;
        } else {
          watchState = { ...watchState, lastHash: checked.hash, showing: true };
          await handleHotkey("auto");
          return;
        }
      }
      removeCaptureFile(regionPath);
    }
    const probePath = join(tmpdir(), `exile-tray-probe-${process.pid}.png`);
    const probe = await windowsHost.probe(title, probePath, 640);
    const watched = await watchInWorker(probePath, "watch");
    removeCaptureFile(probePath);
    const decision = watched.decision;
    const allowed = decision.kind === "altars" ? altarsAuto
      : decision.kind === "expedition" ? runeshapeAuto
      : decision.kind === "logbook" ? logbookAuto
      : true;
    const next = nextWatchState(watchState, allowed ? decision : { ...decision, kind: "none", reason: "Automatic target is off" }, watched.hash);
    watchState = next;
    lastDebugReport = [
      `watchMs: ${Date.now() - started}`,
      `route: ${decision.kind}`,
      `classifyMs: ${watched.elapsedMs}`,
      `mainThreadPollMs: ${lastPollBlockMs.toFixed(2)}`,
    ];
    if (watched.region && decision.kind !== "none" && allowed) {
      regionLock = {
        kind: decision.kind,
        rect: scaleRect(watched.region, { width: watched.width, height: watched.height }, { width: probe.width, height: probe.height }),
        captureWidth: probe.width,
        captureHeight: probe.height,
        windowWidth: probe.width,
        windowHeight: probe.height,
        dpiScale: probe.dpiScale ?? 1,
      };
      saveRegionLock();
    }
    forceFullDetect = false;
    if (next.action === "hide") {
      overlay?.hide();
      stopEscapePoll();
      lastDrawn = null;
      return;
    }
    if (next.action === "scan") await handleHotkey("auto");
  } catch (error) {
    logEvent(`watch missed ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    removeCaptureFile(join(tmpdir(), `exile-tray-probe-${process.pid}.png`));
    removeCaptureFile(join(tmpdir(), `exile-tray-region-${process.pid}.png`));
    watchBusy = false;
  }
}

function regionLockPath(): string {
  return join(dataDir(), "region-lock.json");
}

function saveRegionLock(): void {
  try {
    if (!regionLock) {
      unlinkSync(regionLockPath());
      return;
    }
    writeFileSync(regionLockPath(), JSON.stringify(regionLock), "utf8");
  } catch {
    // A missing lock only means the next check does a full detection.
  }
}

function loadRegionLock(): void {
  try {
    regionLock = JSON.parse(readFileSync(regionLockPath(), "utf8")) as RegionLock;
  } catch {
    regionLock = null;
  }
}

function recalibrateRegions(): void {
  regionLock = null;
  forceFullDetect = true;
  lastDrawn = null;
  watchState = { misses: 0, lastHash: null, lastKind: "none", showing: false };
  saveRegionLock();
  logEvent("recalibrated saved screen regions");
}

interface WatchReply {
  decision: RouteDecision;
  hash: string;
  region: { x: number; y: number; width: number; height: number } | null;
  width: number;
  height: number;
  elapsedMs: number;
  matches: boolean;
}

function startWatchWorker(): void {
  if (watchWorker) return;
  watchWorker = fork(join(__dirname, "watchWorker.js"), [], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", EXILE_APP_ROOT: app.getAppPath() },
  });
  watchWorker.on("exit", () => {
    watchWorker = null;
  });
}

function watchInWorker(imagePath: string, type: "watch" | "region", kind?: string): Promise<WatchReply> {
  startWatchWorker();
  const child = watchWorker;
  if (!child) return Promise.reject(new Error("The screen worker is not running."));
  const requestId = ++watchRequestId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.off("message", onMessage);
      reject(new Error("The screen check timed out."));
    }, 4000);
    const onMessage = (message: { type?: string; requestId?: number; decision?: RouteDecision; hash?: string; region?: WatchReply["region"]; width?: number; height?: number; elapsedMs?: number; matches?: boolean; message?: string }) => {
      if (message.requestId !== requestId) return;
      child.off("message", onMessage);
      clearTimeout(timer);
      if (message.type === "watch-error") {
        reject(new Error(message.message || "The screen check failed."));
        return;
      }
      resolve({
        decision: message.decision ?? { kind: "none", atlas: false, elapsedMs: 0, reason: "No decision" },
        hash: message.hash ?? "",
        region: message.region ?? null,
        width: message.width ?? 1,
        height: message.height ?? 1,
        elapsedMs: message.elapsedMs ?? 0,
        matches: message.matches !== false,
      });
    };
    child.on("message", onMessage);
    child.send({ type, requestId, imagePath, kind });
  });
}

async function handleDebugShot(): Promise<void> {
  if (!settings.debugShot) return;
  const title = adapter?.snapshot().foregroundTitle ?? "";
  if (title !== "Path of Exile 2") return;
  const session = beginScanSession();
  hotkeyActive = true;
  lastDebugBadges = [];
  const folder = join(dataDir(), "debugging");
  mkdirSync(folder, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const imagePath = join(folder, `state-${stamp}.png`);
  const reportPath = join(folder, `state-${stamp}.txt`);
  const timings: string[] = [`Exile Tray ${VERSION}`, `time: ${new Date().toISOString()}`];
  try {
    const captureStarted = Date.now();
    const capture = await captureFocusedWindow(title, imagePath);
    timings.push(`captureMs: ${Date.now() - captureStarted}`);
    const classifyStarted = Date.now();
    const decision: RouteDecision = await classifyCapture(capture.path);
    timings.push(`classifyMs: ${Date.now() - classifyStarted}`, `route: ${decision.kind}`, `reason: ${decision.reason}`);
    const scanStarted = Date.now();
    if (decision.kind === "logbook") {
      const scan = await logbookInWorker(capture.path, session);
      lastDebugBadges = scan.badges;
      timings.push(`plugin: z-trade-expedition`, `ocrMs: ${scan.timings.ocrMs}`, `detectMs: ${scan.timings.detectMs}`, `rows: ${scan.rows.map((row) => row.name).join(", ") || "none"}`);
      if (!scan.found) timings.push(`failed: ${scan.status}`);
    } else if (decision.kind === "altars") {
      const scan = await ritualInWorker(capture.path, prices?.poe2?.lines ?? [], settings.displayCurrency, session);
      lastDebugBadges = scan.badges;
      timings.push(`plugin: z-trade-altars`, `scanMs: ${scan.elapsedMs}`, `items: ${scan.items.length}`);
      if (!scan.found) timings.push(`failed: ${scan.status}`);
    } else {
      const scan = await scanInWorker(capture.path, prices?.poe2?.lines ?? [], settings.displayCurrency, session);
      lastDebugBadges = scan.badges;
      timings.push(`plugin: z-trade-expedition`, `detectMs: ${scan.timings.detectMs}`, `ocrMs: ${scan.timings.rowOcrMs}`, `priceLookupMs: ${scan.timings.matchMs}`, `rows: ${scan.rows.map((row) => row.cleaned).join(" | ") || "none"}`);
      if (!scan.found) timings.push(`failed: ${scan.status ?? scan.failureStage ?? "panel not found"}`);
    }
    const overlayPath = imagePath.replace(/\.png$/i, "-overlay.png");
    saveOverlayShot(imagePath, overlayPath, decision.kind);
    timings.push(
      `scanMs: ${Date.now() - scanStarted}`,
      `renderMs: 0`,
      `overlay: ${overlayPath}`,
      `mainThreadPollMs: ${lastPollBlockMs.toFixed(2)}`,
      `mainThreadDrawMs: ${lastDrawBlockMs.toFixed(2)}`,
      ...lastDebugReport,
    );
  } catch (error) {
    timings.push(`failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  writeFileSync(reportPath, `${timings.join("\n")}\n`, "utf8");
  lastNotice = `Saved a state shot to ${folder}`;
  if (scanSessions.finish(session)) {
    scanLive = false;
    hotkeyActive = false;
  }
  broadcast();
}

function ritualInWorker(imagePath: string, priceLines: PriceLine[], displayCurrency: string, session: number): Promise<RitualScanResult> {
  return ritualWorkerRequest<RitualScanResult>(session, {
    type: "scan-ritual",
    imagePath,
    prices: priceLines,
    appRoot: app.getAppPath(),
    displayCurrency,
    iconDir: ritualIconDir(),
  }, (message) => (message.type === "scan-result" && message.scan ? message.scan as RitualScanResult : null));
}

function ritualWorkerRequest<T>(
  session: number,
  payload: Record<string, unknown>,
  read: (message: { type?: string; requestId?: number; scan?: unknown; present?: boolean; message?: string }) => T | null,
): Promise<T> {
  startScanWorker();
  const child = scanWorker;
  if (!child) return Promise.reject(new Error("The reward reader could not start."));
  const requestId = ++scanRequestId;
  scanJobs += 1;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Reading the reward panel timed out."));
    }, 20000);
    const fail = (error: Error) => {
      cleanup();
      reject(error);
    };
    pendingScanRejects.add(fail);
    const onMessage = (message: { type?: string; requestId?: number; scan?: unknown; present?: boolean; message?: string }) => {
      if (!workerMessageMatches(message.requestId, requestId)) return;
      const value = read(message);
      if (value != null) {
        cleanup();
        if (!scanSessions.isCurrent(session)) {
          reject(new Error("The previous reward scan was abandoned."));
          return;
        }
        resolve(value);
      } else if (message.type === "scan-error") {
        cleanup();
        reject(new Error(message.message || "The reward reader failed."));
      }
    };
    const onExit = () => {
      cleanup();
      reject(new Error("The reward reader stopped. The tray and price checkers are unaffected."));
    };
    let settled = false;
    const cleanup = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      pendingScanRejects.delete(fail);
      child.off("message", onMessage);
      child.off("exit", onExit);
      scanJobs = Math.max(0, scanJobs - 1);
      if (scanJobs === 0 && scanWorkerRestartPending) {
        scanWorkerRestartPending = false;
        restartScanWorker();
      }
    };
    child.on("message", onMessage);
    child.on("exit", onExit);
    child.send({ ...payload, requestId });
  });
}

function startEscapePoll(): void {
  stopEscapePoll();
  if (process.platform !== "win32") return;
  const script = escapeScriptPath(app.getAppPath());
  void readDismissKeys(script).then((keys) => {
    clickDismiss = clickDismissStart(keys.left);
  }).catch(() => {
    clickDismiss = clickDismissStart(false);
  });
  escapeTimer = setInterval(() => {
    if (dismissPollBusy) return;
    dismissPollBusy = true;
    void readDismissKeys(script)
      .then((keys) => {
        if (!overlay?.visible()) {
          stopEscapePoll();
          return;
        }
        if (keys.escape) {
          overlay.hide();
          stopEscapePoll();
          return;
        }
        const next = noteOverlayClick(clickDismiss, keys.left);
        clickDismiss = next.state;
        if (next.hide) {
          overlay.hide();
          stopEscapePoll();
        }
      })
      .catch(() => {
        // Key polling must never disturb the tray.
      })
      .finally(() => {
        dismissPollBusy = false;
      });
  }, 80);
}

async function readDismissKeys(script: string): Promise<{ escape: boolean; left: boolean }> {
  if (windowsHost) {
    try {
      return await windowsHost.poll();
    } catch {
      // Fall back to the one-shot Escape script if the helper is unavailable.
    }
  }
  return { escape: await escapeIsDown(script), left: false };
}

async function captureFocusedWindow(title: string, imagePath: string) {
  const epoch = currentScanSession() ?? scanEpoch;
  if (!scanSessions.canDraw(epoch)) throw new Error("The previous reward scan was abandoned.");
  try {
    let capture;
    if (windowsHost) {
      try {
        capture = await windowsHost.capture(title, imagePath);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/not focused|minimized|too small/i.test(message)) throw error;
      }
    }
    capture = capture ?? await captureGameWindow(captureScriptPath(app.getAppPath()), title, imagePath);
    if (!scanSessions.canDraw(epoch)) throw new Error("The previous reward scan was abandoned.");
    activeCapture = capture;
    if (!autoOverlay) overlay?.showScanning(capture);
    startEscapePoll();
    return capture;
  } catch (error) {
    if (scanSessions.canDraw(epoch)) showScanStatus(error instanceof Error ? error.message : String(error));
    throw error;
  }
}

function stopEscapePoll(): void {
  if (escapeTimer) {
    clearInterval(escapeTimer);
    escapeTimer = null;
  }
}

function tick(): void {
  try {
    const snapshot = adapter?.snapshot() ?? { windows: [], processes: [], foregroundTitle: null };
    locator?.rememberRunning("poe1", snapshot.processes);
    locator?.rememberRunning("poe2", snapshot.processes);
    const presence = detectGames(snapshot);
    if (!presence.poe1 && !checkerRestartBusy("poe1")) heldQuit.poe1 = false;
    if (!presence.poe2 && !checkerRestartBusy("poe2")) heldQuit.poe2 = false;
    const decision = decideCheckerActions(snapshot, managedPaths(), checkerEnabled(), checkerHold());
    for (const action of decision.actions) {
      if (action.type === "start") {
        const last = lastStartAt[action.game] ?? 0;
        if (Date.now() - last > 20000) startChecker(action.game, action.exePath);
      } else if (action.type === "missing" && !missingNotified.has(action.game)) {
        missingNotified.add(action.game);
        lastNotice = `${CHECKERS[action.game].displayName} is not installed. Open Status to download the official installer.`;
        logEvent(lastNotice);
        showWindow();
      }
    }
    syncHotkey();
    broadcast();
  } catch (error) {
    lastNotice = error instanceof Error ? error.message : String(error);
  }
}

function checkerHold() {
  return {
    poe1: heldQuit.poe1 || checkerRestartBusy("poe1"),
    poe2: heldQuit.poe2 || checkerRestartBusy("poe2"),
  };
}

function checkerStopInput(game: GameId) {
  let listen: Promise<{ pids: number[]; ports: number[] }> | null = null;
  const readListen = () => {
    if (!listen) listen = readCheckerListenInfo(game, app.getAppPath());
    return listen;
  };
  const runtime: CheckerRuntime = {
    pids: async () => (await readListen()).pids,
    alive: (pid) => checkerPidAlive(pid),
    verifiedPort: async () => verifiedPortFromListen((await readListen()).ports),
    sendQuit: (port) => sendCheckerQuit(port),
    terminateTree: (pid) => terminateCheckerTree(pid),
    launch: async () => {
      const exePath = locator?.path(game, adapter?.snapshot().processes ?? []) ?? null;
      if (!exePath) throw new Error(`${CHECKERS[game].displayName} is not installed.`);
      startChecker(game, exePath);
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    log: (message) => logEvent(message),
  };
  return {
    key: game,
    name: CHECKERS[game].displayName,
    configPath: join(officialConfigDir(game), "config.json"),
    backupDir: join(dataDir(), "checker-backups", game),
    runtime,
  };
}

function startChecker(game: GameId, exePath: string): void {
  lastStartAt[game] = Date.now();
  logEvent(`Starting ${CHECKERS[game].displayName} from ${exePath}`);
  try {
    const child = spawn(exePath, [], {
      detached: true,
      stdio: "ignore",
      cwd: join(exePath, ".."),
    });
    child.on("error", (error) => {
      lastNotice = `Could not start ${CHECKERS[game].displayName}. ${error.message}`;
      logEvent(lastNotice);
      broadcast();
    });
    child.unref();
    startedByUs.add(game);
    lastNotice = `Started ${CHECKERS[game].displayName}.`;
    logEvent(lastNotice);
  } catch (error) {
    lastNotice = `Could not start ${CHECKERS[game].displayName}. ${error instanceof Error ? error.message : String(error)}`;
    logEvent(lastNotice);
  }
}

async function downloadChecker(game: GameId): Promise<string> {
  const spec = CHECKERS[game];
  const response = await fetch(`https://api.github.com/repos/${spec.githubOwner}/${spec.githubRepo}/releases/latest`, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": userAgent(VERSION, settings.contact),
    },
  });
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status} for ${spec.displayName}.`);
  const release = (await response.json()) as { assets?: ReleaseAsset[] };
  const asset = pickOfficialSetup(game, release.assets ?? []);
  if (!asset) throw new Error(`No official Setup installer was found for ${spec.displayName}.`);
  const dir = join(dataDir(), "downloads");
  mkdirSync(dir, { recursive: true });
  const target = join(dir, asset.name);
  const fileResponse = await fetch(asset.browser_download_url, {
    headers: { "User-Agent": userAgent(VERSION, settings.contact) },
  });
  if (!fileResponse.ok || !fileResponse.body) {
    throw new Error(`Could not download ${asset.name}.`);
  }
  await pipeline(Readable.fromWeb(fileResponse.body as never), createWriteStream(target));
  downloads[game] = target;
  lastNotice = `Downloaded ${asset.name}. Click Run installer when you are ready.`;
  return target;
}

function applyLoginItem(): void {
  if (process.platform !== "win32") return;
  app.setLoginItemSettings({ openAtLogin: settings.startWithWindows });
}

function makePluginHost(pluginId: string, setTray: (items: TrayMenuItem[]) => void): PluginHost {
  return {
    apiVersion: 1,
    pluginId,
    log(message) {
      lastNotice = `${pluginId}: ${message}`;
    },
    notice(message) {
      lastNotice = message;
      broadcast();
    },
    settings: {
      get: () => ({ ...settings }),
    },
    games: {
      snapshot: () => adapter?.snapshot() ?? { windows: [], processes: [], foregroundTitle: null },
      focused: () => {
        const title = adapter?.snapshot().foregroundTitle;
        if (title === "Path of Exile 2") return "poe2";
        if (title === "Path of Exile") return "poe1";
        return null;
      },
    },
    prices: {
      lines: (game) => prices?.[game]?.lines ?? [],
      updatedAt: (game) => prices?.[game]?.updatedAt ?? null,
      league: (game) => prices?.[game]?.league ?? null,
    },
    tray: {
      setItems(items) {
        setTray(items);
        rebuildTray();
      },
    },
    hotkeys: {
      onScanHotkey(handler) {
        hotkeyHandlers.push(handler);
        const list = pluginHotkeyHandlers.get(pluginId) ?? [];
        list.push(handler);
        pluginHotkeyHandlers.set(pluginId, list);
      },
    },
    capture: {
      async captureFocusedGame() {
        if (!hotkeyActive) throw new Error("A plugin may capture the game only after the hotkey is pressed.");
        if (hotkeyCaptureUsed && activeCapture) return activeCapture;
        if (hotkeyCaptureUsed) throw new Error("This hotkey press already captured the game window once.");
        const title = adapter?.snapshot().foregroundTitle ?? "";
        if (title !== "Path of Exile" && title !== "Path of Exile 2") {
          throw new Error("Focus a Path of Exile window before capturing.");
        }
        hotkeyCaptureUsed = true;
        const imagePath = scanCapturePath(currentScanSession() ?? scanSessions.id());
        return captureFocusedWindow(title, imagePath);
      },
    },
    ocr: {
      async readText(imagePath) {
        const bytes = readFileSync(imagePath);
        const image = decodeImage(bytes);
        return createTesseractEngine().recognize(image, "6");
      },
    },
    overlay: {
      showBadges(capture, badges, status) {
        if (!scanSessionIsCurrent(currentScanSession()) || scanDismissed) return;
        overlay?.showBadges(
          capture,
          capture.width,
          capture.height,
          badges.length > 0,
          status ?? null,
          badges,
          autoOverlay ? 0 : settings.overlayTimeoutSeconds,
        );
        startEscapePoll();
      },
      showScan(capture, scan) {
        if (!scanSessionIsCurrent(currentScanSession()) || scanDismissed) return;
        const result = scan as ScanResult;
        const ritual = scan as RitualScanResult;
        const rumourScan = Boolean(result?.badges?.some((badge) => (badge as { rumour?: boolean }).rumour));
        const ritualScan = Array.isArray(ritual?.items) && !result?.rows;
        const priced = result?.rows && result?.badges && !rumourScan
          ? applyRecommendation(result, prices?.poe2?.lines ?? [], recommendSettingsFrom(settings))
          : result;
        const drawn = ritualScan
          ? ritualDrawn(ritual.items ?? [])
          : rumourScan
            ? logbookDrawn((result as unknown as LogbookScanResult).rows ?? [])
            : expeditionDrawn(priced.rows ?? [], priced.badges ?? []);
        if (ritualScan) {
          drawn.rows = drawn.rows.map((row, index) => `${row}|${Math.round(ritual.badges[index]?.anchor.y ?? 0)}`);
        } else if (rumourScan) {
          drawn.rows = drawn.rows.map((row, index) => `${row}|${Math.round(result.badges[index]?.anchor.y ?? 0)}`);
        }
        if (autoOverlay && sameDrawnResult(lastDrawn, drawn) && lastDrawnCapture
          && lastDrawnCapture.x === capture.x && lastDrawnCapture.y === capture.y
          && lastDrawnCapture.width === capture.width && lastDrawnCapture.height === capture.height) {
          return;
        }
        if (autoOverlay && !priced.found) {
          logEvent(`automatic scan stayed silent: ${priced.status ?? "not found"}`);
          return;
        }
        overlay?.show(capture, priced, autoOverlay ? 0 : settings.overlayTimeoutSeconds);
        lastDrawBlockMs = overlay?.lastDrawBlockMs ?? 0;
        lastDrawn = drawn;
        lastDrawnCapture = { x: capture.x, y: capture.y, width: capture.width, height: capture.height };
        startEscapePoll();
      },
      showStatus(message) {
        showScanStatus(message);
      },
      hide() {
        if (!scanSessions.isCurrent(currentScanSession() ?? -1)) return;
        dismissScanSession();
        overlay?.hide();
        stopEscapePoll();
      },
    },
    scan: {
      async run(imagePath, priceLines, _displayCurrency) {
        const session = currentScanSession() ?? scanSessions.id();
        try {
          const scan = await scanInWorker(imagePath, priceLines as PriceLine[], settings.displayCurrency, session);
          if (!scanSessions.isCurrent(session)) throw new Error("The previous reward scan was abandoned.");
          recordScan(imagePath, scan);
          removeCaptureFile(imagePath);
          return scan;
        } catch (error) {
          if (!scanSessions.isCurrent(session)) throw error;
          saveFailedCapture(dataDir(), imagePath);
          removeCaptureFile(imagePath);
          logEvent(`scan failed ${error instanceof Error ? error.message : String(error)}`);
          showScanStatus(error instanceof Error ? error.message : String(error));
          throw error;
        }
      },
      async ritualPresent(imagePath) {
        if (ritualPresentCache.has(imagePath)) return ritualPresentCache.get(imagePath) ?? false;
        if (!existsSync(imagePath)) return false;
        return ritualPresentInWorker(imagePath, currentScanSession() ?? scanSessions.id());
      },
      route() {
        return activeRoute;
      },
      async runLogbook(imagePath) {
        const session = currentScanSession() ?? scanSessions.id();
        const scan = await logbookInWorker(imagePath, session);
        if (!scanSessions.isCurrent(session)) throw new Error("The previous reward scan was abandoned.");
        removeCaptureFile(imagePath);
        return scan;
      },
      async runRitual(imagePath, priceLines, _displayCurrency) {
        const session = currentScanSession() ?? scanSessions.id();
        try {
          const scan = await ritualInWorker(imagePath, priceLines as PriceLine[], settings.displayCurrency, session);
          if (!scanSessions.isCurrent(session)) throw new Error("The previous reward scan was abandoned.");
          logEvent(`ritual scan ${scan.found ? "found" : "missed"} ${scan.items.length} rewards in ${scan.elapsedMs} ms`);
          removeCaptureFile(imagePath);
          return scan;
        } catch (error) {
          if (!scanSessions.isCurrent(session)) throw error;
          saveFailedCapture(dataDir(), imagePath);
          removeCaptureFile(imagePath);
          logEvent(`ritual scan failed ${error instanceof Error ? error.message : String(error)}`);
          showScanStatus(error instanceof Error ? error.message : String(error));
          throw error;
        }
      },
    },
  };
}

async function startPlugins(): Promise<void> {
  mkdirSync(pluginsDir(), { recursive: true });
  let state = emptyPluginState();
  try {
    state = loadPluginState(JSON.parse(readFileSync(pluginStatePath(), "utf8")));
  } catch {
    state = emptyPluginState();
  }
  catalog = new PluginCatalogService(
    pluginsDir(),
    bundledPluginsDir(),
    catalogCachePath(),
    userAgent(VERSION, settings.contact),
  );
  catalog.installBundledDefaults(state);
  restartScanWorker();
  plugins = new PluginRuntime(pluginsDir(), createBuiltinPlugins(), makePluginHost, state, () => {
    hotkeyHandlers.length = 0;
    pluginHotkeyHandlers.clear();
  });
  await plugins.reload();
  savePluginState();
  rebuildTray();
  void syncCatalogPlugins();
}

async function syncCatalogPlugins(): Promise<void> {
  if (!catalog || !plugins) return;
  await catalog.refreshCatalog();
  const notes = await catalog.syncInstalled(plugins.getState());
  if (notes.length) {
    lastNotice = notes[0];
    restartScanWorker();
    await plugins.reload();
    rebuildTray();
  }
  broadcast();
}

function registerIpc(): void {
  ipcMain.handle("state:get", () => publicState());
  ipcMain.handle("regions:recalibrate", () => {
    recalibrateRegions();
    return { ok: true };
  });
  ipcMain.handle("settings:save", (_event, incoming: Partial<AppSettings>) => {
    for (const key of ["hotkey", "altarsHotkey", "debugHotkey"] as const) {
      if (incoming[key] == null) continue;
      const checked = validateHotkey(String(incoming[key]));
      if (!checked.ok || !checked.hotkey) {
        return { ok: false, error: checked.error || "That hotkey cannot be used.", settings, hotkeyError };
      }
      incoming = { ...incoming, [key]: checked.hotkey };
    }
    const previousUrl = settings.ninjaBaseUrl;
    const previousLeagues = `${settings.leaguePoe1}|${settings.leaguePoe2}`;
    settings = sanitizeSettings({ ...settings, ...incoming });
    saveSettingsFile();
    locator?.invalidate();
    applyLoginItem();
    unregisterScanHotkeys();
    if (settings.ninjaBaseUrl !== previousUrl) {
      worker?.kill();
      worker = null;
      startWorker();
    } else if (`${settings.leaguePoe1}|${settings.leaguePoe2}` !== previousLeagues) {
      requestPrices(["poe1", "poe2"], true);
    }
    syncHotkey();
    if (!registeredHotkey) probeHotkeyAvailability();
    broadcast();
    return { ok: true, settings, hotkeyError, error: null };
  });
  ipcMain.handle("prices:refresh", (_event, game: GameId | "both") => {
    const games: GameId[] = game === "poe2" ? ["poe2"] : game === "poe1" ? ["poe1"] : ["poe1", "poe2"];
    requestPrices(games, true);
  });
  ipcMain.handle("plugins:set-enabled", async (_event, id: string, enabled: boolean) => {
    await plugins?.setEnabled(id, enabled);
    savePluginState();
    rebuildTray();
    broadcast();
    return plugins?.records() ?? [];
  });
  ipcMain.handle("plugins:remove", async (_event, id: string) => {
    await plugins?.remove(id);
    savePluginState();
    lastNotice = id === "awakened-poe-trade" || id === "exiled-exchange-2"
      ? "Exile Tray stopped managing that checker. The official app is still installed."
      : "Plugin removed from Exile Tray.";
    rebuildTray();
    broadcast();
    return plugins?.records() ?? [];
  });
  ipcMain.handle("plugins:restore", async (_event, id: string) => {
    if (id === "z-trade-expedition" || id === "z-trade-altars") {
      catalog?.installBundledDefaults({ version: 1, plugins: { [id]: { enabled: true, removed: false } } });
      try {
        await catalog?.installFromCatalog(id);
      } catch {
        // Offline restore keeps the bundled copy.
      }
      restartScanWorker();
    }
    await plugins?.restore(id);
    savePluginState();
    rebuildTray();
    broadcast();
    return pluginRecords();
  });
  ipcMain.handle("plugins:install", async (_event, id: string) => {
    if (!catalog) throw new Error("The plugin catalog is not ready.");
    try {
      await catalog.installFromCatalog(id);
    } catch (error) {
      catalog.installBundledDefaults(plugins?.getState() ?? { version: 1, plugins: {} });
      if (!plugins?.pluginFolder(id)) throw error;
      lastNotice = "The catalog download failed. The plugin already on this computer was kept.";
    }
    restartScanWorker();
    await plugins?.restore(id);
    savePluginState();
    rebuildTray();
    broadcast();
    return pluginRecords();
  });
  ipcMain.handle("updates:check", async () => {
    await updater?.check(true);
  });
  ipcMain.handle("debug:open-folder", async () => {
    const folder = join(dataDir(), "debugging");
    mkdirSync(folder, { recursive: true });
    await shell.openPath(folder);
    return folder;
  });
  ipcMain.handle("plugins:open-folder", async () => {
    mkdirSync(pluginsDir(), { recursive: true });
    const opened = await shell.openPath(pluginsDir());
    if (opened) throw new Error(opened);
  });
  ipcMain.handle("checker:download", async (_event, game: GameId) => {
    const path = await downloadChecker(game);
    broadcast();
    return path;
  });
  ipcMain.handle("checker:run-installer", async (_event, game: GameId) => {
    const path = downloads[game];
    if (!path || !existsSync(path)) throw new Error("Download the official installer first.");
    const opened = await shell.openPath(path);
    if (opened) throw new Error(opened);
    lastNotice = "The official installer was started. Finish its windows, then this app will find the checker.";
    logEvent(`Started the official ${CHECKERS[game].displayName} installer.`);
    void locator?.refreshExpensive();
    broadcast();
  });
  ipcMain.handle("checker:browse", async (_event, game: GameId) => {
    const result = await dialog.showOpenDialog({
      title: `Choose ${CHECKERS[game].displayName}`,
      properties: ["openFile"],
      filters: [{ name: "Program", extensions: ["exe"] }],
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle("recognition:pick", async () => {
    const result = await dialog.showOpenDialog({
      title: "Choose a screenshot to test",
      properties: ["openFile"],
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg"] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return recognizeRewardImage({ game: "poe2", imagePath: result.filePaths[0] }, prices?.poe2?.lines ?? []);
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.whenReady().then(async () => {
    settings = loadSettings();
    process.env.EXILE_APP_ROOT = app.getAppPath();
    mkdirSync(dataDir(), { recursive: true });
    initAppLog(dataDir());
    logEvent(`Exile Tray ${VERSION} started.`);
    locator = new CheckerLocator(
      join(dataDir(), "detected-checkers.json"),
      locateScriptPath(app.getAppPath()),
      (game) => (game === "poe1" ? settings.checkerPathPoe1 : settings.checkerPathPoe2),
    );
    void locator.refreshExpensive();
    loadSavedPrices();
    registerIpc();
    createWindow();
    createTray();
    adapter = new WindowsAdapter(watcherScriptPath(app.getAppPath()));
    adapter.start();
    overlay = new PriceOverlay();
    overlay.setSessionSource(() => scanSessions.id());
    overlay.prepare();
    overlay.onHidden(() => {
      dismissScanSession();
      stopEscapePoll();
    });
    if (process.platform === "win32") {
      windowsHost = new WindowsHost(hostScriptPath(app.getAppPath()));
      windowsHost.start();
    }
    startScanWorker();
    startWatchWorker();
    loadRegionLock();
    applyLoginItem();
    await startPlugins();
    startWorker();
    updater = new AppUpdater(userAgent(VERSION, settings.contact), (notice) => {
      lastNotice = notice.message;
      broadcast();
    });
    updater.start();
    scheduleStaleCheck();
    setInterval(tick, 1000);
    watchTimer = setInterval(() => { void watchGameScreen(); }, 500);
    tick();
  });
}

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  adapter?.stop();
  worker?.kill();
  scanWorker?.kill();
  watchWorker?.kill();
  overlay?.destroy();
  stopEscapePoll();
  windowsHost?.stop();
  if (staleTimer) clearInterval(staleTimer);
  if (watchTimer) clearInterval(watchTimer);
  updater?.stop();
});

app.on("window-all-closed", () => {
  // Tray app stays running.
});
