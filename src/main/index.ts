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
import { decodeImage } from "../core/recognition/image.js";
import { ScanProgress, ScanResult } from "../core/recognition/scan.js";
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
let activeCapture: { x: number; y: number; width: number; height: number; path?: string; title?: string } | null = null;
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
let hotkeyError: string | null = null;
let lastNotice = "";
let hotkeyCaptureUsed = false;
let hotkeyActive = false;
const missingNotified = new Set<GameId>();
const downloads: Partial<Record<GameId, string>> = {};
const startedByUs = new Set<GameId>();
const lastStartAt: Partial<Record<GameId, number>> = {};
const hotkeyHandlers: Array<() => void | Promise<void>> = [];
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
    width: 980,
    height: 760,
    minWidth: 760,
    minHeight: 560,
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
  const parsed = parseHotkey(settings.hotkey);
  if (!want || !parsed) {
    if (registeredHotkey) {
      globalShortcut.unregister(registeredHotkey);
      registeredHotkey = null;
    }
    return;
  }
  if (registeredHotkey === parsed.accelerator) return;
  if (registeredHotkey) globalShortcut.unregister(registeredHotkey);
  const ok = globalShortcut.register(parsed.accelerator, onHotkey);
  registeredHotkey = ok ? parsed.accelerator : null;
  reportHotkeyRegistration(ok);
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
  if (registeredHotkey === parsed.accelerator) {
    hotkeyError = null;
    return;
  }
  const ok = globalShortcut.register(parsed.accelerator, onHotkey);
  if (ok) globalShortcut.unregister(parsed.accelerator);
  reportHotkeyRegistration(ok);
}

function onHotkey(): void {
  void handleHotkey();
}

async function handleHotkey(): Promise<void> {
  if (overlay?.visible() || scanLive) {
    dismissScanSession();
    overlay?.hide();
    stopEscapePoll();
    return;
  }
  const session = beginScanSession();
  hotkeyActive = true;
  hotkeyCaptureUsed = false;
  if (scanJobs > 0) abandonScanWorker();
  try {
    await scanSessions.storage.run(session, async () => {
      if (pluginOn("z-trade-expedition")) {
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
        lastNotice = pluginOn("z-trade-altars")
          ? "Z Trade Altars is not implemented yet."
          : "No scan plugin is enabled. Install or turn on Z Trade Expedition in Options.";
        showScanStatus(lastNotice);
        broadcast();
      }
      for (const handler of hotkeyHandlers) {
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

function beginScanSession(): number {
  const session = scanSessions.begin();
  scanLive = true;
  scanDismissed = false;
  scanEpoch = session;
  activeCapture = null;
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
        detail: progress.badge.detail,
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
  await overlay?.hideForCapture();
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
    overlay?.showScanning(capture);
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
      },
    },
    capture: {
      async captureFocusedGame() {
        if (!hotkeyActive) throw new Error("A plugin may capture the game only after the hotkey is pressed.");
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
          settings.overlayTimeoutSeconds,
        );
        startEscapePoll();
      },
      showScan(capture, scan) {
        if (!scanSessionIsCurrent(currentScanSession()) || scanDismissed) return;
        overlay?.show(capture, scan as ScanResult, settings.overlayTimeoutSeconds);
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
  ipcMain.handle("settings:save", (_event, incoming: Partial<AppSettings>) => {
    if (incoming.hotkey != null) {
      const checked = validateHotkey(String(incoming.hotkey));
      if (!checked.ok || !checked.hotkey) {
        return { ok: false, error: checked.error || "That hotkey cannot be used.", settings, hotkeyError };
      }
      incoming = { ...incoming, hotkey: checked.hotkey };
    }
    const previousUrl = settings.ninjaBaseUrl;
    const previousLeagues = `${settings.leaguePoe1}|${settings.leaguePoe2}`;
    settings = sanitizeSettings({ ...settings, ...incoming });
    saveSettingsFile();
    locator?.invalidate();
    applyLoginItem();
    if (registeredHotkey) {
      globalShortcut.unregister(registeredHotkey);
      registeredHotkey = null;
    }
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
    tick();
  });
}

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  adapter?.stop();
  worker?.kill();
  scanWorker?.kill();
  overlay?.destroy();
  stopEscapePoll();
  windowsHost?.stop();
  if (staleTimer) clearInterval(staleTimer);
  updater?.stop();
});

app.on("window-all-closed", () => {
  // Tray app stays running.
});
