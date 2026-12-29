import { chooseRecommendedIndex, isGambleReward, RecommendSettings } from "./recommend.js";
import { PriceLine } from "./prices/types.js";
import { ScanResult } from "./recognition/scan.js";

const TYPICAL_CHAOS: Record<string, number> = {
  "unique belt": 40,
  "random currency": 12,
  "rare unique item": 8,
  "very rare unique item": 25,
};

export function recommendSettingsFrom(settings: {
  recommendRules: RecommendSettings["rules"];
  gambleOrder: RecommendSettings["gambleOrder"];
  gambleThresholdChaos: number;
  gamblesNeverBeatGuaranteed: boolean;
}): RecommendSettings {
  return {
    rules: settings.recommendRules,
    gambleOrder: settings.gambleOrder,
    gambleThresholdChaos: settings.gambleThresholdChaos,
    gamblesNeverBeatGuaranteed: settings.gamblesNeverBeatGuaranteed,
  };
}

/** Mark the recommended Expedition badge. Does not change prices or other badge styling. */
export function applyRecommendation(scan: ScanResult, prices: PriceLine[], settings: RecommendSettings): ScanResult {
  if (!scan.found || !scan.rows.length) return scan;
  const rows = scan.rows.map((row) => {
    const name = row.matchedName || row.name || row.cleaned;
    const line = prices.find((price) => price.name === row.matchedName || price.name === row.name);
    const priceChaos = line?.chaosValue == null ? null : line.chaosValue * Math.max(1, row.quantity);
    return {
      name,
      priceChaos,
      gamble: isGambleReward(name) || Boolean(scan.badges.find((badge) => badge.name === row.matchedName && badge.low && badge.high)),
      typicalChaos: typicalChaos(name),
    };
  });
  const index = chooseRecommendedIndex(rows, settings);
  if (index == null) return scan;
  return {
    ...scan,
    badges: scan.badges.map((badge, badgeIndex) => ({ ...badge, recommended: badgeIndex === index })),
  };
}

function typicalChaos(name: string): number | null {
  const normalized = name.toLowerCase();
  for (const [key, value] of Object.entries(TYPICAL_CHAOS)) {
    if (normalized.includes(key)) return value;
  }
  return null;
}
