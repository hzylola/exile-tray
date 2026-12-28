export const OVERLAY_PAINT_FALLBACK_MS = 180;

/**
 * The overlay window is shown only after the renderer has painted the frame
 * that was just sent. A newer frame or a hide makes an older show stale.
 */
export class OverlayPaintGate {
  private latest = 0;
  private visible = false;
  private resolvers = new Map<number, () => void>();

  nextFrame(): number {
    return ++this.latest;
  }

  isLatest(id: number): boolean {
    return id === this.latest;
  }

  cancel(): number {
    const id = ++this.latest;
    this.visible = false;
    for (const resolve of this.resolvers.values()) resolve();
    this.resolvers.clear();
    return id;
  }

  ack(id: number): void {
    const resolve = this.resolvers.get(id);
    if (!resolve) return;
    this.resolvers.delete(id);
    resolve();
  }

  async whenReady(
    id: number,
    alreadyVisible: boolean,
    wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    fallbackMs = OVERLAY_PAINT_FALLBACK_MS,
  ): Promise<"show" | "update" | "stale"> {
    if (id !== this.latest) return "stale";
    if (alreadyVisible) {
      this.visible = true;
      return "update";
    }
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        this.resolvers.delete(id);
        resolve();
      };
      this.resolvers.set(id, finish);
      void wait(fallbackMs).then(finish);
    });
    if (id !== this.latest) return "stale";
    this.visible = true;
    return "show";
  }
}
