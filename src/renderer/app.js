import { DEFAULT_HOTKEY, hotkeyFromStroke } from "./hotkey.js";
import { draftFromSettings, draftsEqual, nextOptionsView } from "./optionsDraft.js";
import { formatDisplay, ratesFromLines } from "./prices/displayCurrency.js";

const api = window.exileTray;
let state = null;
let priceGame = "poe1";
let priceQuery = "";
let priceCategory = "";
let optionsView = { dirty: false, mounted: false, draft: null };
let optionsMessage = "";
let optionsError = "";
let hotkeyMessage = "";
let hotkeyStatusError = "";
let hotkeyRecording = false;
let statusRenderKey = "";
let pluginRenderKey = "";
let priceRenderKey = "";
let currencyMessage = "";

document.getElementById("disclaimer").textContent =
  "This product isn't affiliated with or endorsed by Grinding Gear Games in any way.";

for (const button of document.querySelectorAll("nav button")) {
  button.addEventListener("click", () => showTab(button.dataset.tab));
}

function showTab(tab) {
  for (const other of document.querySelectorAll("nav button")) other.classList.toggle("active", other.dataset.tab === tab);
  for (const section of document.querySelectorAll(".tab")) section.classList.toggle("active", section.id === tab);
  if (tab === "prices") renderPrices();
  if (tab === "options") renderOptions();
  if (tab === "status") renderStatus();
}

function gameName(game) {
  return game === "poe2" ? "Path of Exile 2" : "Path of Exile";
}

function checkerName(game) {
  return game === "poe2" ? "Exiled Exchange 2" : "Awakened PoE Trade";
}

function checkerStatusLabel(pluginStatus, actionType, running) {
  if (pluginStatus === "removed") return "Removed";
  if (pluginStatus === "disabled") return "Disabled";
  if (actionType === "already-running" || (running && actionType !== "leave-idle")) return "Running";
  if (actionType === "leave-idle") return "Left running while the game is closed";
  if (actionType === "start") return "Starting";
  if (actionType === "disabled") return "Disabled";
  if (actionType === "missing") return "Not installed";
  if (running) return "Running";
  return "Idle";
}

function checkerNeedsInstaller(pluginStatus, actionType, running, path) {
  if (pluginStatus === "disabled" || pluginStatus === "removed") return false;
  if (running) return false;
  return !path || actionType === "missing";
}

function renderStatus() {
  const root = document.getElementById("status");
  if (!state) {
    root.textContent = "Starting…";
    return;
  }
  const statusKey = JSON.stringify({
    presence: state.decision?.presence,
    actions: state.decision?.actions,
    paths: state.paths,
    plugins: (state.plugins || []).map((plugin) => [plugin.manifest.id, plugin.status]),
    downloads: state.downloads,
    notice: state.notice,
    platform: state.platform,
    version: state.version,
  });
  if (statusKey === statusRenderKey && root.childElementCount) return;
  statusRenderKey = statusKey;
  const presence = state.decision.presence;
  const lines = [];
  lines.push(`<div class="card"><strong>Exile Tray ${escapeHtml(state.version || "")}</strong><p class="muted">Installed version</p></div>`);
  lines.push(`<div class="card"><strong>Games</strong><p>Path of Exile: ${presence.poe1 ? "running" : "not running"}</p><p>Path of Exile 2: ${presence.poe2 ? "running" : "not running"}</p>`);
  if (presence.clientProcessWithoutWindow) {
    lines.push(`<p class="muted">A Path of Exile program is open, but its window is not ready yet. The two games use the same program names, so this app waits for the window title.</p>`);
  }
  if (state.platform !== "win32") {
    lines.push(`<p class="bad">Game detection runs on Windows. This window is only a preview on this computer.</p>`);
  }
  lines.push(`</div>`);

  for (const game of ["poe1", "poe2"]) {
    const path = state.paths[game];
    const action = state.decision.actions.find((item) => item.game === game);
    const pluginId = game === "poe1" ? "awakened-poe-trade" : "exiled-exchange-2";
    const plugin = (state.plugins || []).find((item) => item.manifest.id === pluginId);
    const running = action?.type === "already-running" || action?.type === "leave-idle";
    const status = checkerStatusLabel(plugin?.status, action?.type, running);
    const pathText = path ? path : (running ? "Running. Install path is not recorded yet." : "Install path not found yet.");
    lines.push(`<div class="card"><strong>${checkerName(game)}</strong><p>${gameName(game)} checker: ${status}</p><p class="muted">${pathText}</p>`);
    if (checkerNeedsInstaller(plugin?.status, action?.type, running, path)) {
      lines.push(`<div class="row"><button data-download="${game}">Download official installer</button>`);
      if (state.downloads[game]) {
        lines.push(`<button class="primary" data-run="${game}">Run installer</button>`);
      }
      lines.push(`</div><p class="muted">The installer is downloaded from the project's GitHub releases. It runs only after you click Run installer.</p>`);
    }
    lines.push(`</div>`);
  }

  if (state.notice) lines.push(`<div class="card">${escapeHtml(state.notice)}</div>`);
  lines.push(`<div class="card muted">When a game closes, its checker is left open. That is safer than forcing it shut, and the checker can attach again when the game returns. The official checkers keep their own tray icons. Exile Tray cannot hide those icons without modifying the official apps.</div>`);
  root.innerHTML = lines.join("");
  root.querySelectorAll("[data-download]").forEach((button) => {
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await api.downloadChecker(button.dataset.download);
      } catch (error) {
        alert(error.message || String(error));
      }
    });
  });
  root.querySelectorAll("[data-run]").forEach((button) => {
    button.addEventListener("click", async () => {
      try {
        await api.runInstaller(button.dataset.run);
      } catch (error) {
        alert(error.message || String(error));
      }
    });
  });
}

function formatPrice(line, rates) {
  const currency = state?.settings?.displayCurrency || "ecd";
  const divine = line.divineValue ?? (line.primaryCurrency === "divine" ? line.primaryValue : null);
  if (divine == null || !Number.isFinite(divine)) {
    if (line.primaryValue != null) return { text: `${line.primaryValue} ${line.primaryCurrency || ""}`.trim(), tier: "plain" };
    return { text: "?", tier: "plain" };
  }
  return formatDisplay(
    { divine, exalted: line.exaltedValue, chaos: line.chaosValue },
    currency,
    rates,
  );
}

function variantText(variant) {
  const parts = [];
  if (variant.baseType) parts.push(variant.baseType);
  if (variant.variant) parts.push(variant.variant);
  if (variant.links != null) parts.push(`${variant.links}-link`);
  if (variant.gemLevel != null) parts.push(`level ${variant.gemLevel}`);
  if (variant.gemQuality != null) parts.push(`${variant.gemQuality}%`);
  if (variant.corrupted === true) parts.push("corrupted");
  if (variant.mapTier != null) parts.push(`tier ${variant.mapTier}`);
  return parts.join(" · ");
}

function renderPrices() {
  const root = document.getElementById("prices");
  if (!root.querySelector("#price-search")) mountPrices(root);
  updatePrices(root);
}

function mountPrices(root) {
  root.innerHTML = `
    <div class="card">
      <div class="row">
        <button data-game="poe1">Path of Exile</button>
        <button data-game="poe2">Path of Exile 2</button>
        <button class="primary" id="refresh-prices">Update from poe.ninja</button>
      </div>
      <p id="price-league"></p>
      <p id="price-updated"></p>
      <p class="muted">Prices come from poe.ninja and are saved on this computer. Variants stay on separate rows. The display currency is chosen in Options.</p>
      <p id="price-busy" hidden>Updating prices… A full update can take about a minute, because requests are spaced out.</p>
      <p class="bad" id="price-error" hidden></p>
      <p class="bad" id="price-book-errors" hidden></p>
      <div class="row">
        <input id="price-search" type="text" placeholder="Search" />
        <select id="price-category"><option value="">All categories</option></select>
      </div>
    </div>
    <div class="card">
      <table>
        <thead><tr><th></th><th>Item</th><th>Variant</th><th>Category</th><th>Price</th></tr></thead>
        <tbody id="price-rows"></tbody>
      </table>
      <p class="muted" id="price-count"></p>
    </div>
  `;
  root.querySelectorAll("[data-game]").forEach((button) => {
    button.addEventListener("click", () => {
      priceGame = button.dataset.game;
      priceCategory = "";
      renderPrices();
    });
  });
  root.querySelector("#refresh-prices").addEventListener("click", () => api.refreshPrices(priceGame));
  root.querySelector("#price-search").addEventListener("input", (event) => {
    priceQuery = event.target.value;
    updatePrices(root);
  });
  root.querySelector("#price-category").addEventListener("change", (event) => {
    priceCategory = event.target.value;
    updatePrices(root);
  });
}

function updatePrices(root) {
  const book = state?.prices?.[priceGame];
  const lines = book?.lines || [];
  const updated = book?.updatedAt ? new Date(book.updatedAt).toLocaleString() : "not updated yet";
  const categories = [...new Set(lines.map((line) => line.categoryLabel))].sort();
  const query = priceQuery.trim().toLowerCase();
  const rows = lines.filter((line) => {
    if (priceCategory && line.categoryLabel !== priceCategory) return false;
    if (!query) return true;
    return `${line.name} ${variantText(line.variant)}`.toLowerCase().includes(query);
  }).slice(0, 300);
  const currency = state?.settings?.displayCurrency || "ecd";
  const rowKey = JSON.stringify({
    priceGame,
    priceQuery,
    priceCategory,
    currency,
    revision: state?.priceRevision ?? 0,
    updated: book?.updatedAt ?? null,
    count: lines.length,
    busy: Boolean(state?.priceBusy),
    error: state?.priceError || "",
    bookErrors: book?.errors || [],
  });
  const rowsUnchanged = priceRenderKey === rowKey && root.querySelector("#price-rows")?.childElementCount === rows.length;

  root.querySelectorAll("[data-game]").forEach((button) => {
    button.classList.toggle("primary", button.dataset.game === priceGame);
  });
  root.querySelector("#price-league").textContent = `League: ${book?.league ? book.league.name : "unknown"}`;
  root.querySelector("#price-updated").textContent = `Last updated: ${updated}`;
  const busy = root.querySelector("#price-busy");
  busy.hidden = !state?.priceBusy;
  const error = root.querySelector("#price-error");
  error.hidden = !state?.priceError;
  error.textContent = state?.priceError || "";
  const bookErrors = root.querySelector("#price-book-errors");
  bookErrors.hidden = !book?.errors?.length;
  bookErrors.textContent = book?.errors?.length ? book.errors.join(" · ") : "";

  const search = root.querySelector("#price-search");
  if (document.activeElement !== search && search.value !== priceQuery) search.value = priceQuery;

  const category = root.querySelector("#price-category");
  const categoryKey = categories.join("\n");
  if (category.dataset.key !== categoryKey) {
    const selected = priceCategory;
    category.innerHTML = `<option value="">All categories</option>${categories.map((name) => `<option>${escapeHtml(name)}</option>`).join("")}`;
    category.dataset.key = categoryKey;
    category.value = selected;
  } else if (document.activeElement !== category && category.value !== priceCategory) {
    category.value = priceCategory;
  }

  if (rowsUnchanged) return;
  priceRenderKey = rowKey;

  // Currency rates depend on the whole table. Computing them once keeps a
  // PoE 1 switch from repeating that scan for every visible row.
  const rates = ratesFromLines(lines);
  root.querySelector("#price-rows").innerHTML = rows.map((line) => {
    const price = formatPrice(line, rates);
    return `<tr>
            <td>${line.iconUrl ? `<img class="icon" alt="" src="${escapeAttr(line.iconUrl)}" />` : ""}</td>
            <td>${escapeHtml(line.name)}</td>
            <td>${escapeHtml(variantText(line.variant) || "—")}</td>
            <td>${escapeHtml(line.categoryLabel)}</td>
            <td class="price tier-${escapeAttr(price.tier)}">${escapeHtml(price.text)}</td>
          </tr>`;
  }).join("");
  root.querySelector("#price-count").textContent = `Showing ${rows.length} rows. Search to narrow the list.`;
}

function leagueOptions(game, selected) {
  const leagues = state?.prices?.[game]?.leagues || [];
  const current = state?.prices?.[game]?.league;
  const options = [`<option value="">Current league${current ? ` (${escapeHtml(current.name)})` : ""}</option>`];
  for (const league of leagues) {
    const value = league.id;
    options.push(`<option value="${escapeAttr(value)}" ${value === selected ? "selected" : ""}>${escapeHtml(league.name)}</option>`);
  }
  if (selected && !leagues.some((league) => league.id === selected)) {
    options.push(`<option value="${escapeAttr(selected)}" selected>${escapeHtml(selected)}</option>`);
  }
  return options.join("");
}

function pluginStatusLabel(plugin) {
  if (plugin.status === "not-implemented") return "Not implemented yet";
  if (plugin.status === "enabled") return "On";
  if (plugin.status === "disabled") return "Off";
  if (plugin.status === "removed") return "Removed";
  if (plugin.status === "failed") return "Failed";
  return plugin.status;
}

function currentOptionsDraft() {
  if (optionsView.draft) return optionsView.draft;
  return draftFromSettings(state?.settings || {});
}

function markOptionsDirty() {
  const draft = readOptionsForm();
  const saved = draftFromSettings(state?.settings || {});
  optionsView = { dirty: !draftsEqual(draft, saved), mounted: true, draft };
  optionsMessage = "";
  optionsError = "";
}

function readOptionsForm() {
  const value = (id) => document.getElementById(id)?.value ?? "";
  return {
    checkerPathPoe1: value("path-poe1"),
    checkerPathPoe2: value("path-poe2"),
    startWithWindows: Boolean(document.getElementById("start-windows")?.checked),
    hotkey: optionsView.draft?.hotkey || state?.settings?.hotkey || DEFAULT_HOTKEY,
    ninjaBaseUrl: value("ninja-url"),
    contact: value("contact"),
    priceRefreshHours: value("refresh-hours"),
    overlayTimeoutSeconds: value("overlay-timeout"),
    leaguePoe1: value("league-poe1"),
    leaguePoe2: value("league-poe2"),
    displayCurrency: value("display-currency") || "ecd",
  };
}

function renderPluginList() {
  const list = document.getElementById("plugin-list");
  if (!list) return;
  const plugins = state.plugins || [];
  const pluginKey = JSON.stringify({
    plugins: plugins.map((plugin) => [plugin.manifest.id, plugin.manifest.name, plugin.manifest.description, plugin.status, plugin.error, plugin.source]),
    catalog: state.catalog || [],
  });
  if (pluginKey === pluginRenderKey && list.childElementCount) return;
  pluginRenderKey = pluginKey;
  list.innerHTML = plugins.map((plugin) => `
          <div class="plugin-row">
            <div>
              <strong>${escapeHtml(plugin.manifest.name)}</strong>
              <p class="muted">${escapeHtml(plugin.manifest.description || "")}</p>
              <p>${escapeHtml(pluginStatusLabel(plugin))}${plugin.error ? ` · ${escapeHtml(plugin.error)}` : ""}</p>
            </div>
            <div class="row">
              ${plugin.status === "removed"
                ? `<button data-restore="${escapeAttr(plugin.manifest.id)}">${plugin.source === "catalog" ? "Install" : "Restore"}</button>`
                : `<button data-toggle="${escapeAttr(plugin.manifest.id)}" data-enabled="${plugin.status === "disabled" ? "1" : "0"}">${plugin.status === "disabled" ? "Enable" : "Disable"}</button>
                   <button data-remove="${escapeAttr(plugin.manifest.id)}">Remove</button>
                   ${catalogUpdateButton(plugin)}`}
            </div>
          </div>
        `).join("");
  bindPluginButtons(list);
}

function renderOptions(force = false) {
  const root = document.getElementById("options");
  const settings = state?.settings;
  if (!settings) return;
  optionsView = nextOptionsView(optionsView, draftFromSettings(settings));
  if (!force && root.querySelector("#hotkey-card")) {
    if (!optionsView.dirty && !hotkeyRecording) {
      const draft = optionsView.draft || draftFromSettings(settings);
      syncLeagueSelect("league-poe1", "poe1", draft.leaguePoe1);
      syncLeagueSelect("league-poe2", "poe2", draft.leaguePoe2);
      syncOptionsForm(draft);
    }
    renderPluginList();
    const catalogNote = document.getElementById("catalog-note");
    if (catalogNote) catalogNote.textContent = state.catalogError ? `Plugin catalog: ${state.catalogError}. Installed plugins are still used.` : "";
    refreshHotkeyStatus();
    return;
  }
  const draft = optionsView.draft || draftFromSettings(settings);
  optionsView.mounted = true;
  root.innerHTML = `
    <div class="card" id="hotkey-card">
      <strong>Hotkey</strong>
      <label for="hotkey-recorder">Scan hotkey</label>
      <div class="row">
        <button type="button" id="hotkey-recorder" class="hotkey-recorder">${escapeHtml(hotkeyRecording ? "Press a key…" : draft.hotkey)}</button>
        <button type="button" id="hotkey-reset">Reset to default</button>
        <button type="button" class="primary" id="save-hotkey">Save hotkey</button>
      </div>
      <p class="muted">Click the hotkey, then press the key or combination you want. Ctrl, Shift, and Alt combinations work, and so do F1–F24 and numpad keys. A letter or number alone is rejected because it would block typing. Escape cancels recording. The key is read from the physical key, so a Hebrew layout still records the same key. Default is Ctrl+Shift+Q. Ctrl+Q is a Path of Exile 2 skill key. The hotkey is active only while a game window is focused.</p>
      <p id="hotkey-status" class="${hotkeyStatusError ? "bad" : "good"}">${escapeHtml(hotkeyStatusError || hotkeyMessage || state.hotkeyError || "")}</p>
    </div>
    <div class="card">
      <strong>Prices</strong>
      <label for="league-poe1">Path of Exile league</label>
      <select id="league-poe1">${leagueOptions("poe1", draft.leaguePoe1)}</select>
      <label for="league-poe2">Path of Exile 2 league</label>
      <select id="league-poe2">${leagueOptions("poe2", draft.leaguePoe2)}</select>
      <label for="display-currency">Currency used to display prices</label>
      <div class="row">
        <select id="display-currency">
          <option value="ecd" ${draft.displayCurrency === "ecd" ? "selected" : ""}>Exalted + Chaos + Divine</option>
          <option value="cd" ${draft.displayCurrency === "cd" ? "selected" : ""}>Chaos + Divine</option>
          <option value="auto" ${draft.displayCurrency === "auto" ? "selected" : ""}>Auto</option>
          <option value="divine" ${draft.displayCurrency === "divine" ? "selected" : ""}>Divine</option>
          <option value="exalted" ${draft.displayCurrency === "exalted" ? "selected" : ""}>Exalted</option>
          <option value="chaos" ${draft.displayCurrency === "chaos" ? "selected" : ""}>Chaos</option>
        </select>
        <span id="currency-status" class="good">${escapeHtml(currencyMessage)}</span>
      </div>
      <label for="refresh-hours">Hours before a scan may download prices again</label>
      <input id="refresh-hours" type="text" value="${escapeAttr(draft.priceRefreshHours)}" />
      <p class="muted">Exile Tray updates poe.ninja when it starts. A scan uses the saved prices, and downloads again only when that copy is older than this interval. If a download fails, the saved prices stay in use. The interval can be from 1 to 168 hours.</p>
      <label for="ninja-url">poe.ninja address</label>
      <input id="ninja-url" type="text" value="${escapeAttr(draft.ninjaBaseUrl)}" />
      <label for="contact">Contact name or email for poe.ninja</label>
      <input id="contact" type="text" value="${escapeAttr(draft.contact)}" />
    </div>
    <div class="card">
      <strong>Plugins</strong>
      <p class="muted">Each plugin can be turned off or removed without changing the others. Removing Awakened PoE Trade or Exiled Exchange 2 only stops Exile Tray from managing that official app. It does not uninstall it.</p>
      <div id="plugin-list"></div>
      <div class="row"><button id="open-plugins">Open plugins folder</button></div>
      <p class="muted">User plugins are loaded from ${escapeHtml(state.pluginsDir || "the plugins folder")}. Z Trade plugins can also be installed and updated from the Exile Tray catalog. See PLUGINS.md for the plugin format.</p>
      <p class="muted" id="catalog-note">${state.catalogError ? `Plugin catalog: ${escapeHtml(state.catalogError)}. Installed plugins are still used.` : ""}</p>
      <div class="row"><button id="check-updates">Check for updates</button></div>
    </div>
    <div class="card">
      <strong>Checkers and overlay</strong>
      <label>Awakened PoE Trade program</label>
      <div class="row"><input id="path-poe1" type="text" value="${escapeAttr(draft.checkerPathPoe1)}" /><button data-browse="poe1">Browse</button></div>
      <label>Exiled Exchange 2 program</label>
      <div class="row"><input id="path-poe2" type="text" value="${escapeAttr(draft.checkerPathPoe2)}" /><button data-browse="poe2">Browse</button></div>
      <label><input id="start-windows" type="checkbox" ${draft.startWithWindows ? "checked" : ""} /> Start with Windows</label>
      <label for="overlay-timeout">Seconds to keep reward prices on screen</label>
      <input id="overlay-timeout" type="text" value="${escapeAttr(draft.overlayTimeoutSeconds)}" />
      <p class="muted">The hotkey reads the Runeshape Combinations panel once. A click in the game, Escape, the same hotkey, or this timer hides the prices.</p>
      <div class="row"><button class="primary" id="save-settings">Save options</button><span id="save-status" class="${optionsError ? "bad" : "good"}">${escapeHtml(optionsError || optionsMessage)}</span></div>
    </div>
  `;
  renderPluginList();
  root.querySelectorAll("input, select").forEach((field) => {
    if (field.id === "display-currency") {
      field.addEventListener("change", () => {
        void saveDisplayCurrency();
      });
      return;
    }
    field.addEventListener("input", markOptionsDirty);
    field.addEventListener("change", markOptionsDirty);
  });
  root.querySelectorAll("[data-browse]").forEach((button) => {
    button.addEventListener("click", async () => {
      const chosen = await api.browseChecker(button.dataset.browse);
      if (!chosen) return;
      document.getElementById(button.dataset.browse === "poe1" ? "path-poe1" : "path-poe2").value = chosen;
      markOptionsDirty();
    });
  });
  root.querySelector("#hotkey-recorder").addEventListener("click", () => startHotkeyRecording());
  root.querySelector("#hotkey-reset").addEventListener("click", () => {
    void applyHotkey(DEFAULT_HOTKEY);
  });
  root.querySelector("#save-hotkey").addEventListener("click", () => {
    void applyHotkey(currentOptionsDraft().hotkey);
  });
  root.querySelector("#save-settings").addEventListener("click", () => {
    void saveOptions();
  });
  root.querySelector("#open-plugins").addEventListener("click", () => api.openPluginsFolder());
  root.querySelector("#check-updates").addEventListener("click", () => api.checkForUpdates());
}

function bindPluginButtons(root) {
  root.querySelectorAll("[data-toggle]").forEach((button) => {
    button.addEventListener("click", async () => {
      await api.setPluginEnabled(button.dataset.toggle, button.dataset.enabled === "1");
    });
  });
  root.querySelectorAll("[data-remove]").forEach((button) => {
    button.addEventListener("click", async () => {
      await api.removePlugin(button.dataset.remove);
    });
  });
  root.querySelectorAll("[data-restore]").forEach((button) => {
    button.addEventListener("click", async () => {
      await api.restorePlugin(button.dataset.restore);
    });
  });
  root.querySelectorAll("[data-install]").forEach((button) => {
    button.addEventListener("click", async () => {
      await api.installPlugin(button.dataset.install);
    });
  });
}

function syncLeagueSelect(id, game, selected) {
  const field = document.getElementById(id);
  if (!field || document.activeElement === field) return;
  const html = leagueOptions(game, selected);
  if (field.dataset.key !== html) {
    field.innerHTML = html;
    field.dataset.key = html;
  }
  if (field.value !== selected) field.value = selected;
}

function syncOptionsForm(draft) {
  setFieldValue("path-poe1", draft.checkerPathPoe1);
  setFieldValue("path-poe2", draft.checkerPathPoe2);
  setFieldValue("ninja-url", draft.ninjaBaseUrl);
  setFieldValue("contact", draft.contact);
  setFieldValue("refresh-hours", draft.priceRefreshHours);
  setFieldValue("overlay-timeout", draft.overlayTimeoutSeconds);
  setFieldValue("league-poe1", draft.leaguePoe1);
  setFieldValue("league-poe2", draft.leaguePoe2);
  setFieldValue("display-currency", draft.displayCurrency);
  const start = document.getElementById("start-windows");
  if (start && document.activeElement !== start) start.checked = Boolean(draft.startWithWindows);
  const recorder = document.getElementById("hotkey-recorder");
  if (recorder && !hotkeyRecording) recorder.textContent = draft.hotkey;
}

function setFieldValue(id, value) {
  const field = document.getElementById(id);
  if (!field || document.activeElement === field) return;
  if (field.value !== String(value ?? "")) field.value = String(value ?? "");
}

function refreshHotkeyStatus() {
  if (hotkeyRecording) return;
  const status = document.getElementById("hotkey-status");
  if (!status) return;
  const text = hotkeyStatusError || hotkeyMessage || state?.hotkeyError || "";
  status.className = hotkeyStatusError || state?.hotkeyError ? "bad" : "good";
  status.textContent = text;
}

function startHotkeyRecording() {
  hotkeyRecording = true;
  hotkeyStatusError = "";
  hotkeyMessage = "Press the new hotkey. Escape cancels.";
  const button = document.getElementById("hotkey-recorder");
  if (button) button.textContent = "Press a key…";
  const status = document.getElementById("hotkey-status");
  if (status) {
    status.className = "muted";
    status.textContent = hotkeyMessage;
  }
}

function stopHotkeyRecording() {
  hotkeyRecording = false;
  const button = document.getElementById("hotkey-recorder");
  if (button) button.textContent = currentOptionsDraft().hotkey;
}

async function applyHotkey(hotkey) {
  const result = await api.saveSettings({ hotkey });
  if (!result?.ok) {
    hotkeyStatusError = result?.error || "The hotkey could not be saved.";
    hotkeyMessage = "";
    renderOptions(true);
    return;
  }
  optionsView = { dirty: optionsView.dirty, mounted: true, draft: { ...currentOptionsDraft(), hotkey: result.settings.hotkey } };
  const saved = draftFromSettings(result.settings);
  const draft = readOptionsForm();
  draft.hotkey = result.settings.hotkey;
  optionsView = { dirty: !draftsEqual({ ...draft, hotkey: result.settings.hotkey }, saved), mounted: true, draft };
  hotkeyStatusError = result.hotkeyError || "";
  hotkeyMessage = hotkeyStatusError ? "" : "Saved";
  renderOptions(true);
}

async function saveDisplayCurrency() {
  const currency = document.getElementById("display-currency")?.value || "ecd";
  const status = document.getElementById("currency-status");
  const result = await api.saveSettings({ displayCurrency: currency });
  if (!result?.ok) {
    currencyMessage = "";
    if (status) {
      status.className = "bad";
      status.textContent = result?.error || "The display currency could not be saved.";
    }
    return;
  }
  if (state) state.settings = result.settings;
  const form = readOptionsForm();
  form.displayCurrency = result.settings.displayCurrency;
  const saved = draftFromSettings(result.settings);
  optionsView = { dirty: !draftsEqual(form, saved), mounted: true, draft: form };
  currencyMessage = "Saved";
  if (status) {
    status.className = "good";
    status.textContent = currencyMessage;
  }
  priceRenderKey = "";
}

async function saveOptions() {
  const draft = readOptionsForm();
  const result = await api.saveSettings({
    checkerPathPoe1: draft.checkerPathPoe1,
    checkerPathPoe2: draft.checkerPathPoe2,
    startWithWindows: draft.startWithWindows,
    hotkey: draft.hotkey,
    ninjaBaseUrl: draft.ninjaBaseUrl,
    contact: draft.contact,
    priceRefreshHours: Number(draft.priceRefreshHours),
    overlayTimeoutSeconds: Number(draft.overlayTimeoutSeconds),
    leaguePoe1: draft.leaguePoe1,
    leaguePoe2: draft.leaguePoe2,
    displayCurrency: draft.displayCurrency,
  });
  if (!result?.ok) {
    optionsError = result?.error || "Options could not be saved.";
    optionsMessage = "";
    optionsView = { dirty: true, mounted: true, draft };
    renderOptions(true);
    return;
  }
  optionsView = { dirty: false, mounted: true, draft: draftFromSettings(result.settings) };
  optionsError = result.hotkeyError || "";
  optionsMessage = optionsError ? "" : "Saved";
  if (result.hotkeyError) {
    hotkeyStatusError = result.hotkeyError;
    hotkeyMessage = "";
  }
  renderOptions(true);
}

function catalogUpdateButton(plugin) {
  const entry = (state.catalog || []).find((item) => item.id === plugin.manifest.id);
  if (!entry?.updateAvailable) return "";
  return `<button data-install="${escapeAttr(plugin.manifest.id)}">Update to ${escapeHtml(entry.availableVersion)}</button>`;
}

function renderLater() {
  const root = document.getElementById("later");
  root.innerHTML = `
    <div class="card">
      <strong>Z Trade</strong>
      <p>Expedition reads the Path of Exile 2 Runeshape Combinations panel after one hotkey press and draws prices from the saved poe.ninja table. Altars, for Ritual, is present as a plugin slot and is not implemented yet.</p>
      <p>You can also test a screenshot file here.</p>
      <button id="pick-image">Test an image file</button>
      <pre id="recognize-result" class="muted"></pre>
    </div>
  `;
  root.querySelector("#pick-image").addEventListener("click", async () => {
    const result = await api.recognizeFile();
    root.querySelector("#recognize-result").textContent = result ? JSON.stringify(result, null, 2) : "";
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}
function escapeAttr(value) {
  return escapeHtml(value);
}

function render() {
  renderStatus();
  renderPrices();
  renderOptions();
  if (!document.getElementById("later").dataset.ready) {
    renderLater();
    document.getElementById("later").dataset.ready = "1";
  }
}

document.addEventListener("keydown", (event) => {
  if (!hotkeyRecording) return;
  if (event.repeat) return;
  event.preventDefault();
  event.stopPropagation();
  const result = hotkeyFromStroke({
    code: event.code,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
  });
  if (result.pending) return;
  if (result.cancel) {
    stopHotkeyRecording();
    hotkeyMessage = "";
    hotkeyStatusError = "";
    const status = document.getElementById("hotkey-status");
    if (status) status.textContent = "";
    return;
  }
  if (!result.ok || !result.hotkey) {
    hotkeyStatusError = result.error || "That key cannot be used as the scan hotkey.";
    hotkeyMessage = "";
    const status = document.getElementById("hotkey-status");
    if (status) {
      status.className = "bad";
      status.textContent = hotkeyStatusError;
    }
    return;
  }
  stopHotkeyRecording();
  void applyHotkey(result.hotkey);
}, true);

api.getState().then((next) => {
  state = next;
  render();
});
api.onState((next) => {
  const prices = next.prices ?? state?.prices ?? null;
  const priceRevision = next.priceRevision ?? state?.priceRevision ?? 0;
  state = { ...next, prices, priceRevision };
  renderStatus();
  if (document.getElementById("prices").classList.contains("active")) renderPrices();
  if (document.getElementById("options").classList.contains("active")) renderOptions();
});
api.onPrices((payload) => {
  if (!state) return;
  state = {
    ...state,
    prices: payload.prices,
    priceRevision: payload.priceRevision,
    priceError: payload.priceError,
    priceBusy: payload.priceBusy,
  };
  if (document.getElementById("prices").classList.contains("active")) renderPrices();
  if (document.getElementById("options").classList.contains("active")) renderOptions();
});
api.onTab((tab) => {
  showTab(tab === "settings" ? "options" : tab);
  render();
});
