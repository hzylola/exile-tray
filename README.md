# Exile Tray

Exile Tray is a Windows tray helper for Path of Exile and Path of Exile 2. It starts the matching official price checker, keeps a local copy of poe.ninja prices, and can read Runeshape rewards locally.

This product isn't affiliated with or endorsed by Grinding Gear Games in any way.

## Install

Download the latest release from [GitHub Releases](https://github.com/hzylola/exile-tray/releases):

- `ExileTray-0.4.7-win-x64.exe` — Setup installer. This build can update itself.
- `ExileTray-0.4.7-portable.exe` — runs without installing Exile Tray. This build checks for updates and opens the release page. It does not replace itself.

Windows SmartScreen may warn because the files are not signed.

The official price checkers are separate. Install those with their own Setup programs, not their portable builds:

- [Awakened PoE Trade](https://github.com/SnosMe/awakened-poe-trade/releases) for Path of Exile
- [Exiled Exchange 2](https://github.com/Kvan7/Exiled-Exchange-2/releases) for Path of Exile 2

Exile Tray downloads those checkers only from their official GitHub releases.

## What it does

- Watches for the Path of Exile and Path of Exile 2 windows. The window title chooses the game, because the two games share program names.
- Manages two built-in checker plugins: Awakened PoE Trade and Exiled Exchange 2. Removing one of those plugins only stops Exile Tray from managing that app. It does not uninstall it.
- Installs Z Trade Expedition and Z Trade Altars from the plugin catalog in this repository. Those plugins can be updated without replacing the whole app. Downloads are checked with a SHA-256 checksum. If the catalog cannot be reached, Exile Tray keeps the plugins already installed.
- Leaves the official checkers unmodified, so their own updates keep arriving.
- Starts a managed checker if its game is open and the checker is not already running. A checker is left running when the game closes.
- Updates poe.ninja when the app starts, and again from the tray with **Update from poe.ninja**. A scan uses the saved prices, and downloads again only when that copy is older than the refresh interval in Options. The default interval is 24 hours. If a download fails, the saved prices stay in use.
- Checks GitHub Releases for a newer Exile Tray on startup and every 6 hours. **Check for updates** is in the tray menu.
- Has one Exile Tray tray icon. Its menu includes the official checker actions that can be triggered without modifying those apps, Z Trade, **Update from poe.ninja**, **Check for updates**, **Options**, and **Quit**.
- Options includes the scan hotkey, the league for each game, the currency used to display prices, the refresh interval, and plugin management. Click the hotkey and press a combination, a function key, or a numpad key. The new hotkey is saved immediately. Unsaved Options edits stay in the form until Save options. The default hotkey is Ctrl+Shift+Q.
- In Path of Exile 2, one hotkey press captures the game window once, reads the Runeshape Combinations panel locally, and draws prices from the saved poe.ninja cache.
- Loads extra plugins from the user plugins folder. See [PLUGINS.md](PLUGINS.md).

Z Trade Altars is a plugin slot. Ritual recognition is not implemented yet.

## Official checker tray actions

Both Awakened PoE Trade and Exiled Exchange 2 use the same tray menu: Settings/League, Open in Browser, Open config folder, and Quit.

Exile Tray can show the same Settings/League reminder, open the official config folder, and open the checker's local page when that checker is running. Restart and Quit ask that checker to quit through its local page, after backing up a valid `config.json`. If the checker stays open, Exile Tray stops only that checker's processes. After Quit, Exile Tray does not start that checker again until the game is next started or Restart is chosen.

Those official apps keep their own tray icons. Exile Tray cannot hide them without modifying the official apps.

## What it does not do

- It does not bundle or modify the checkers.
- It does not read or change game memory or game files.
- It does not press keys or click in the game.
- It does not watch the screen in the background. The hotkey takes one capture of the focused game window.
- It does not invent Ritual altar recognition.
- It does not include a poe.ninja backend. The price address can be changed in Options.

## poe.ninja

poe.ninja asks desktop apps to send requests through their own backend. This app calls poe.ninja from the player's computer, with an identifying User-Agent, ETag checks, and a disk cache. A shared backend would be needed before any wider distribution that sends many players' requests straight to poe.ninja.

## Develop

```bash
npm install
npm test
npm start
npm run dist:win
```

Game detection, checker launching, the tray, and the hotkey need Windows. Tests for those decisions run anywhere. Screenshot-based Runeshape tests run only when local fixture images are present. Those images are not part of this repository.

## Release

Releases are published manually. Follow [docs/RELEASE.md](docs/RELEASE.md). The source tree also contains `.github/workflows/release.yml` for a tag build if that workflow can be pushed later.

## Credits and licenses

Exile Tray uses these third-party components:

| Component | Use | License |
| --- | --- | --- |
| [Electron](https://github.com/electron/electron) | Desktop shell | MIT |
| [electron-updater](https://github.com/electron-userland/electron-builder) | Updates from GitHub Releases | MIT |
| [extract-zip](https://github.com/maxogden/extract-zip) | Plugin archive install | BSD-2-Clause |
| [pngjs](https://github.com/pngjs/pngjs) | PNG decode | MIT |
| [jpeg-js](https://github.com/jpeg-js/jpeg-js) | JPEG decode | BSD-3-Clause |
| [Tesseract OCR](https://github.com/tesseract-ocr/tesseract) 5.5.5 | Local reward text | Apache-2.0 |
| [Leptonica](http://www.leptonica.org/) | Used by Tesseract | BSD-2-Clause |
| tessdata_fast English 4.1.0 | OCR language data | Apache-2.0 |

Tesseract and Leptonica license texts are in `resources/tesseract/`.

Awakened PoE Trade and Exiled Exchange 2 are separate projects. Exile Tray starts the official installs and does not include their code.

This product isn't affiliated with or endorsed by Grinding Gear Games in any way.
