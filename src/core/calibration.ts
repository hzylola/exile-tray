import { Rect } from "./recognition/image.js";

export interface SavedArea {
  rect: Rect;
  windowWidth: number;
  windowHeight: number;
  dpiScale: number;
}

export interface CalibrationState {
  expedition: SavedArea | null;
  altars: SavedArea | null;
}

export function emptyCalibration(): CalibrationState {
  return { expedition: null, altars: null };
}

export function areaMatches(area: SavedArea | null, windowWidth: number, windowHeight: number, dpiScale: number): boolean {
  if (!area) return false;
  if (area.windowWidth !== windowWidth || area.windowHeight !== windowHeight) return false;
  return Math.abs(area.dpiScale - dpiScale) < 0.01;
}

/** Recalibrate forgets the saved areas. It does not capture or search. */
export function clearCalibration(): CalibrationState {
  return emptyCalibration();
}

export function calibrationForSize(state: CalibrationState, windowWidth: number, windowHeight: number, dpiScale: number): CalibrationState {
  return {
    expedition: areaMatches(state.expedition, windowWidth, windowHeight, dpiScale) ? state.expedition : null,
    altars: areaMatches(state.altars, windowWidth, windowHeight, dpiScale) ? state.altars : null,
  };
}
