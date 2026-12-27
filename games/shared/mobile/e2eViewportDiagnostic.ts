import { RESPONSIVE_VIEWPORTS } from "./e2eViewport";

interface ViewportPage {
  setViewportSize(viewport: { width: number; height: number }): Promise<void>;
  locator(selector: string): { evaluate<Result>(callback: (node: Element) => Result): Promise<Result> };
  waitForTimeout(milliseconds: number): Promise<void>;
}
type Emit = (entry: Record<string, unknown>) => void;

/** Opt-in E2E diagnostic for Side Scroller and Color Match: collect CSS box and intrinsic canvas size atomically.
 * Keep all 18 viewports and the original 20 x 100ms retry, fit and aspect thresholds.
 * The calling Playwright test retains its 30s overall timeout.
 */
export async function expectResponsiveCanvas(
  page: ViewportPage,
  emit: Emit = entry => console.log("viewport-diagnostic", JSON.stringify(entry)),
  sha = process.env.GITHUB_SHA ?? process.env.LOCAL_TEST_SHA ?? "local-unset",
): Promise<void> {
  const started = performance.now();
  for (const [index, viewport] of RESPONSIVE_VIEWPORTS.entries()) {
    const record = (phase: string, attempt: number, extra: Record<string, unknown> = {}) =>
      emit({ sha, index: index + 1, viewport, phase, attempt, elapsedMs: performance.now() - started, ...extra });
    record("before-resize", 0);
    await page.setViewportSize(viewport);
    let valid = false;
    let diagnostic = "canvas unavailable";
    for (let attempt = 1; attempt <= 20 && !valid; attempt += 1) {
      record("before-read", attempt);
      const measured = await page.locator("canvas").evaluate(element => {
        const node = element as HTMLCanvasElement;
        const r = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return {
          box: { x: r.x, y: r.y, width: r.width, height: r.height },
          width: node.width, height: node.height, cssWidth: style.width, cssHeight: style.height,
          visible: node.isConnected && node.getClientRects().length > 0 &&
            style.display !== "none" && style.visibility === "visible",
        };
      });
      const { box, width, height, visible } = measured;
      const insideViewport = box.x >= -1 && box.y >= -1 &&
        box.x + box.width <= viewport.width + 1 && box.y + box.height <= viewport.height + 1;
      const aspectError = Math.abs(box.width / box.height - width / height);
      valid = visible && width > 0 && height > 0 && box.width > 0 && box.height > 0 &&
        insideViewport && aspectError < 0.02;
      const result = { measured, insideViewport, aspectError, valid };
      diagnostic = JSON.stringify(result);
      record("read-complete", attempt, result);
      if (!valid) {
        record("before-wait", attempt);
        await page.waitForTimeout(100);
      }
    }
    if (!valid) throw new Error(`canvas did not fit ${viewport.width}x${viewport.height} without stretching: ${diagnostic}`);
  }
}
