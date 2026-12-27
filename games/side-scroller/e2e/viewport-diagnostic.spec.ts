import { test, expect, type Page } from "@playwright/test";
import { expectResponsiveCanvas } from "./viewport-diagnostic";
import { RESPONSIVE_VIEWPORTS } from "../../shared/mobile/e2eViewport";

const sha = "isolated-fixture";
const layout = '<style>html,body{margin:0}canvas{display:block;width:min(100vw,177.777777vh);height:auto}</style><canvas width="800" height="450"></canvas>';
for (const fault of ["none", "hidden", "overflow", "stretch"] as const) {
  test(`viewport diagnostic ${fault}`, async ({ page }) => {
    await page.setContent(layout);
    const log: Record<string, unknown>[] = [];
    const wrapper = {
      setViewportSize: async (viewport: {width:number;height:number}) => {
        await page.setViewportSize(viewport);
        if (viewport.width === 390 && fault !== "none") {
          await page.locator("canvas").evaluate((node, kind) => {
            const canvas = node as HTMLCanvasElement;
            if (kind === "hidden") canvas.style.visibility = "hidden";
            if (kind === "overflow") { canvas.style.width = "392px"; canvas.style.height = "220.5px"; }
            if (kind === "stretch") canvas.style.height = "100px";
          }, fault);
        }
      },
      locator: page.locator.bind(page), waitForTimeout: page.waitForTimeout.bind(page),
    };
    const result = expectResponsiveCanvas(wrapper, entry => log.push(entry), sha);
    if (fault === "none") {
      await result;
      expect(log.filter(x => x.phase === "read-complete" && x.valid)).toHaveLength(RESPONSIVE_VIEWPORTS.length);
    } else {
      await expect(result).rejects.toThrow("390x844");
      expect(log.filter(x => x.phase === "read-complete" && x.index === 2 && x.valid === false)).toHaveLength(20);
    }
    expect(log[0]).toMatchObject({phase:"before-resize",index:1,sha});
    expect(log.every(x => typeof x.elapsedMs === "number" && x.sha === sha)).toBe(true);
  });
}

test("viewport diagnostic retains context when geometry read stalls", async ({ page }) => {
  await page.setContent(layout);
  const records: Record<string, unknown>[] = [];
  let resume: (() => void) | undefined;
  const stalled = new Promise<void>(resolve => { resume = resolve; });
  const wrapper = {
    setViewportSize: page.setViewportSize.bind(page),
    locator: ((selector: string) => {
      const actual = page.locator(selector);
      return new Proxy(actual, {get(target, prop) {
        if (prop === "evaluate") return async (...args: Parameters<typeof target.evaluate>) => {
          await stalled;
          return target.evaluate(...args);
        };
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      }});
    }) as Page["locator"],
    waitForTimeout: page.waitForTimeout.bind(page),
  };
  const promise = expectResponsiveCanvas(wrapper, e => records.push(e), sha);
  await expect.poll(() => records.some(e => e.phase === "before-read")).toBe(true);
  expect(records.at(-1)).toMatchObject({phase:"before-read", index:1, viewport:RESPONSIVE_VIEWPORTS[0],attempt:1,sha});
  expect(records.some(e => e.phase === "read-complete")).toBe(false);
  resume!();
  await promise;
});
