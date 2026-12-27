export interface OptionsDraft {
  checkerPathPoe1: string;
  checkerPathPoe2: string;
  startWithWindows: boolean;
  hotkey: string;
  ninjaBaseUrl: string;
  contact: string;
  priceRefreshHours: string;
  overlayTimeoutSeconds: string;
  leaguePoe1: string;
  leaguePoe2: string;
  displayCurrency: string;
}

export interface OptionsViewState {
  dirty: boolean;
  mounted: boolean;
  draft: OptionsDraft | null;
}

/** Background state updates must not replace a form the user is still editing. */
export function shouldRenderOptionsForm(view: OptionsViewState): boolean {
  return !view.dirty || !view.mounted;
}

export function draftFromSettings(settings: {
  checkerPathPoe1?: string;
  checkerPathPoe2?: string;
  startWithWindows?: boolean;
  hotkey?: string;
  ninjaBaseUrl?: string;
  contact?: string;
  priceRefreshHours?: number;
  overlayTimeoutSeconds?: number;
  leaguePoe1?: string;
  leaguePoe2?: string;
  displayCurrency?: string;
}): OptionsDraft {
  return {
    checkerPathPoe1: settings.checkerPathPoe1 ?? "",
    checkerPathPoe2: settings.checkerPathPoe2 ?? "",
    startWithWindows: Boolean(settings.startWithWindows),
    hotkey: settings.hotkey ?? "",
    ninjaBaseUrl: settings.ninjaBaseUrl ?? "",
    contact: settings.contact ?? "",
    priceRefreshHours: String(settings.priceRefreshHours ?? 24),
    overlayTimeoutSeconds: String(settings.overlayTimeoutSeconds ?? 12),
    leaguePoe1: settings.leaguePoe1 ?? "",
    leaguePoe2: settings.leaguePoe2 ?? "",
    displayCurrency: settings.displayCurrency ?? "auto",
  };
}

export function draftsEqual(left: OptionsDraft, right: OptionsDraft): boolean {
  return (Object.keys(left) as Array<keyof OptionsDraft>).every((key) => left[key] === right[key]);
}

/** Plugin list refreshes keep the current draft. Clean forms adopt the saved settings. */
export function nextOptionsView(
  view: OptionsViewState,
  incoming: OptionsDraft,
): OptionsViewState {
  if (view.dirty && view.draft) return { dirty: true, mounted: view.mounted, draft: view.draft };
  return { dirty: false, mounted: view.mounted, draft: incoming };
}
