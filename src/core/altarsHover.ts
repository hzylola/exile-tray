export interface HoverRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AltarsHoverTarget {
  index: number;
  footprint: HoverRect;
  badge: HoverRect;
}

export interface PhysicalWindow {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Map a physical screen cursor into overlay DIP coordinates. */
export function cursorToOverlay(
  cursor: { x: number; y: number },
  windowPhysical: PhysicalWindow,
  dpiScale: number,
): { x: number; y: number } {
  const scale = dpiScale > 0 ? dpiScale : 1;
  return {
    x: (cursor.x - windowPhysical.x) / scale,
    y: (cursor.y - windowPhysical.y) / scale,
  };
}

/** Capture-local pixels to overlay DIP, including the saved-region offset. */
export function captureBoxToOverlay(
  box: HoverRect,
  capture: PhysicalWindow,
  windowPhysical: PhysicalWindow,
  dpiScale: number,
): HoverRect {
  const scale = dpiScale > 0 ? dpiScale : 1;
  return {
    x: (capture.x - windowPhysical.x + box.x) / scale,
    y: (capture.y - windowPhysical.y + box.y) / scale,
    width: box.width / scale,
    height: box.height / scale,
  };
}

export function pointInHoverRect(x: number, y: number, rect: HoverRect): boolean {
  return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;
}

/** The hovered badge is the item whose footprint or badge contains the cursor. */
export function hitAltarsBadge(point: { x: number; y: number }, targets: AltarsHoverTarget[]): number | null {
  for (const target of targets) {
    if (pointInHoverRect(point.x, point.y, target.footprint) || pointInHoverRect(point.x, point.y, target.badge)) {
      return target.index;
    }
  }
  return null;
}

export const ALTARS_BADGE_FADE = 0.3;
export const ALTARS_HOVER_POLL_MS = 40;
