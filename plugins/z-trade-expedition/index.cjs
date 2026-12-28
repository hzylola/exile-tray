/**
 * Z Trade Expedition.
 * One hotkey press captures the Path of Exile 2 window once and reads the
 * Runeshape Combinations panel with the scan code shipped in this plugin.
 */

module.exports = {
  async activate(host) {
    host.hotkeys.onScanHotkey(() => runExpedition(host));
  },
  deactivate() {},
};

async function runExpedition(host) {
  if (host.games.focused() !== "poe2") {
    host.notice("Runeshape prices are for Path of Exile 2.");
    host.overlay.showStatus("Runeshape prices are for Path of Exile 2.");
    return;
  }
  const prices = host.prices.lines("poe2");
  if (!prices.length) {
    host.notice("Prices are not loaded yet.");
    host.overlay.showStatus("Prices are not loaded yet.");
    return;
  }
  const capture = await host.capture.captureFocusedGame();
  const settings = host.settings.get();
  const scan = await host.scan.run(capture.path, prices, settings.displayCurrency || "ecd");
  host.overlay.showScan(capture, scan);
  if (scan && scan.found) {
    const count = Array.isArray(scan.badges) ? scan.badges.filter((badge) => badge && !badge.label && badge.priceText !== "?").length : 0;
    host.notice(`Read ${count} priced rewards from the Runeshape panel.`);
  } else {
    host.notice((scan && scan.status) || "Runeshape panel not found");
  }
}
