const api = window.exileTray;
let state = null;
let priceGame = "poe1";
let priceQuery = "";
let priceCategory = "";

document.getElementById("disclaimer").textContent =
  "This product isn't affiliated with or endorsed by Grinding Gear Games in any way.";

for (const button of document.querySelectorAll("nav button")) {
  button.addEventListener("click", () => showTab(button.dataset.tab));
}

function showTab(tab) {
  for (const other of document.querySelectorAll("nav button")) other.classList.toggle("active", other.dataset.tab === tab);
  for (const section of document.querySelectorAll(".tab")) section.classList.toggle("active", section.id === tab);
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
  const presence = state.decision.presence;
  const lines = [];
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

function formatPrice(line) {
  const currency = state?.settings?.displayCurrency || "auto";
  if (currency === "divine" && line.divineValue != null) return `${trimNum(line.divineValue)} divine`;
  if (currency === "exalted" && line.exaltedValue != null) return `${trimNum(line.exaltedValue)} exalted`;
  if (currency === "chaos" && line.chaosValue != null) return `${trimNum(line.chaosValue)} chaos`;
  if (line.chaosValue != null) return `${trimNum(line.chaosValue)} chaos`;
  if (line.divineValue != null) return `${trimNum(line.divineValue)} divine`;
  if (line.primaryValue != null) return `${trimNum(line.primaryValue)} ${line.primaryCurrency || ""}`.trim();
  return "?";
}

function trimNum(value) {
  if (value >= 100) return value.toFixed(0);
  if (value >= 10) return value.toFixed(1);
  return value.toFixed(2);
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
  const book = state?.prices?.[priceGame];
  const updated = book?.updatedAt ? new Date(book.updatedAt).toLocaleString() : "not updated yet";
  const categories = [...new Set((book?.lines || []).map((line) => line.categoryLabel))].sort();
  const query = priceQuery.trim().toLowerCase();
  const rows = (book?.lines || []).filter((line) => {
    if (priceCategory && line.categoryLabel !== priceCategory) return false;
    if (!query) return true;
    return `${line.name} ${variantText(line.variant)}`.toLowerCase().includes(query);
  }).slice(0, 300);

  root.innerHTML = `
    <div class="card">
      <div class="row">
        <button data-game="poe1" class="${priceGame === "poe1" ? "primary" : ""}">Path of Exile</button>
        <button data-game="poe2" class="${priceGame === "poe2" ? "primary" : ""}">Path of Exile 2</button>
        <button class="primary" id="refresh-prices">Update from poe.ninja</button>
      </div>
      <p>League: ${book?.league ? escapeHtml(book.league.name) : "unknown"}</p>
      <p>Last updated: ${escapeHtml(updated)}</p>
      <p class="muted">Prices come from poe.ninja and are saved on this computer. Variants stay on separate rows. The display currency is chosen in Options.</p>
      ${state?.priceBusy ? `<p>Updating prices… A full update can take about a minute, because requests are spaced out.</p>` : ""}
      ${state?.priceError ? `<p class="bad">${escapeHtml(state.priceError)}</p>` : ""}
      ${book?.errors?.length ? `<p class="bad">${escapeHtml(book.errors.join(" · "))}</p>` : ""}
      <div class="row">
        <input id="price-search" type="text" placeholder="Search" value="${escapeAttr(priceQuery)}" />
        <select id="price-category"><option value="">All categories</option>${categories.map((name) => `<option ${name === priceCategory ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")}</select>
      </div>
    </div>
    <div class="card">
      <table>
        <thead><tr><th></th><th>Item</th><th>Variant</th><th>Category</th><th>Price</th></tr></thead>
        <tbody>
          ${rows.map((line) => `<tr>
            <td>${line.iconUrl ? `<img class="icon" alt="" src="${escapeAttr(line.iconUrl)}" />` : ""}</td>
            <td>${escapeHtml(line.name)}</td>
            <td>${escapeHtml(variantText(line.variant) || "—")}</td>
            <td>${escapeHtml(line.categoryLabel)}</td>
            <td class="price">${escapeHtml(formatPrice(line))}</td>
          </tr>`).join("")}
        </tbody>
      </table>
      <p class="muted">Showing ${rows.length} rows. Search to narrow the list.</p>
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
    renderPrices();
    const input = document.getElementById("price-search");
    input.focus();
    input.setSelectionRange(priceQuery.length, priceQuery.length);
  });
  root.querySelector("#price-category").addEventListener("change", (event) => {
    priceCategory = event.target.value;
    renderPrices();
  });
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

function renderOptions() {
  const root = document.getElementById("options");
  const settings = state?.settings;
  if (!settings) return;
  const plugins = state.plugins || [];
  root.innerHTML = `
    <div class="card" id="hotkey-card">
      <strong>Hotkey</strong>
      <label for="hotkey">Scan hotkey</label>
      <input id="hotkey" type="text" value="${escapeAttr(settings.hotkey)}" />
      <p class="muted">This is the key that reads the reward panel once. Default is Ctrl+Shift+Q. Ctrl+Q is a Path of Exile 2 skill key. The hotkey is active only while a game window is focused.</p>
    </div>
    <div class="card">
      <strong>Prices</strong>
      <label for="league-poe1">Path of Exile league</label>
      <select id="league-poe1">${leagueOptions("poe1", settings.leaguePoe1)}</select>
      <label for="league-poe2">Path of Exile 2 league</label>
      <select id="league-poe2">${leagueOptions("poe2", settings.leaguePoe2)}</select>
      <label for="display-currency">Currency used to display prices</label>
      <select id="display-currency">
        <option value="auto" ${settings.displayCurrency === "auto" ? "selected" : ""}>Auto</option>
        <option value="divine" ${settings.displayCurrency === "divine" ? "selected" : ""}>Divine</option>
        <option value="exalted" ${settings.displayCurrency === "exalted" ? "selected" : ""}>Exalted</option>
        <option value="chaos" ${settings.displayCurrency === "chaos" ? "selected" : ""}>Chaos</option>
      </select>
      <label for="refresh-hours">Hours before a scan may download prices again</label>
      <input id="refresh-hours" type="text" value="${escapeAttr(String(settings.priceRefreshHours ?? 24))}" />
      <p class="muted">Exile Tray updates poe.ninja when it starts. A scan uses the saved prices, and downloads again only when that copy is older than this interval. If a download fails, the saved prices stay in use. The interval can be from 1 to 168 hours.</p>
      <label for="ninja-url">poe.ninja address</label>
      <input id="ninja-url" type="text" value="${escapeAttr(settings.ninjaBaseUrl)}" />
      <label for="contact">Contact name or email for poe.ninja</label>
      <input id="contact" type="text" value="${escapeAttr(settings.contact)}" />
    </div>
    <div class="card">
      <strong>Plugins</strong>
      <p class="muted">Each plugin can be turned off or removed without changing the others. Removing Awakened PoE Trade or Exiled Exchange 2 only stops Exile Tray from managing that official app. It does not uninstall it.</p>
      <div id="plugin-list">
        ${plugins.map((plugin) => `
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
        `).join("")}
      </div>
      <div class="row"><button id="open-plugins">Open plugins folder</button></div>
      <p class="muted">User plugins are loaded from ${escapeHtml(state.pluginsDir || "the plugins folder")}. Z Trade plugins can also be installed and updated from the Exile Tray catalog. See PLUGINS.md for the plugin format.</p>
      ${state.catalogError ? `<p class="muted">Plugin catalog: ${escapeHtml(state.catalogError)}. Installed plugins are still used.</p>` : ""}
      <div class="row"><button id="check-updates">Check for updates</button></div>
    </div>
    <div class="card">
      <strong>Checkers and overlay</strong>
      <label>Awakened PoE Trade program</label>
      <div class="row"><input id="path-poe1" type="text" value="${escapeAttr(settings.checkerPathPoe1)}" /><button data-browse="poe1">Browse</button></div>
      <label>Exiled Exchange 2 program</label>
      <div class="row"><input id="path-poe2" type="text" value="${escapeAttr(settings.checkerPathPoe2)}" /><button data-browse="poe2">Browse</button></div>
      <label><input id="start-windows" type="checkbox" ${settings.startWithWindows ? "checked" : ""} /> Start with Windows</label>
      <label for="overlay-timeout">Seconds to keep reward prices on screen</label>
      <input id="overlay-timeout" type="text" value="${escapeAttr(String(settings.overlayTimeoutSeconds ?? 12))}" />
      <p class="muted">The hotkey reads the Runeshape Combinations panel once. Escape, the same hotkey, or this timer hides the prices.</p>
      <div class="row"><button class="primary" id="save-settings">Save options</button></div>
    </div>
  `;
  root.querySelectorAll("[data-browse]").forEach((button) => {
    button.addEventListener("click", async () => {
      const chosen = await api.browseChecker(button.dataset.browse);
      if (!chosen) return;
      document.getElementById(button.dataset.browse === "poe1" ? "path-poe1" : "path-poe2").value = chosen;
    });
  });
  root.querySelector("#save-settings").addEventListener("click", async () => {
    await api.saveSettings({
      checkerPathPoe1: document.getElementById("path-poe1").value,
      checkerPathPoe2: document.getElementById("path-poe2").value,
      startWithWindows: document.getElementById("start-windows").checked,
      hotkey: document.getElementById("hotkey").value,
      ninjaBaseUrl: document.getElementById("ninja-url").value,
      contact: document.getElementById("contact").value,
      priceRefreshHours: Number(document.getElementById("refresh-hours").value),
      overlayTimeoutSeconds: Number(document.getElementById("overlay-timeout").value),
      leaguePoe1: document.getElementById("league-poe1").value,
      leaguePoe2: document.getElementById("league-poe2").value,
      displayCurrency: document.getElementById("display-currency").value,
    });
  });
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
  root.querySelector("#open-plugins").addEventListener("click", () => api.openPluginsFolder());
  root.querySelector("#check-updates").addEventListener("click", () => api.checkForUpdates());
  root.querySelectorAll("[data-install]").forEach((button) => {
    button.addEventListener("click", async () => {
      await api.installPlugin(button.dataset.install);
    });
  });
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

function optionsAreBeingEdited() {
  const active = document.activeElement;
  if (!document.getElementById("options").classList.contains("active")) return false;
  return Boolean(active && (active.tagName === "INPUT" || active.tagName === "SELECT"));
}

function render() {
  renderStatus();
  renderPrices();
  if (!optionsAreBeingEdited()) renderOptions();
  if (!document.getElementById("later").dataset.ready) {
    renderLater();
    document.getElementById("later").dataset.ready = "1";
  }
}

api.getState().then((next) => {
  state = next;
  render();
});
api.onState((next) => {
  state = next;
  renderStatus();
  if (document.getElementById("prices").classList.contains("active")) renderPrices();
  if (document.getElementById("options").classList.contains("active") && !optionsAreBeingEdited()) renderOptions();
});
api.onTab((tab) => {
  showTab(tab === "settings" ? "options" : tab);
  render();
});
