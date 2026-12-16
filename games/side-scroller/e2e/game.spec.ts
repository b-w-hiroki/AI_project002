import { mkdir, writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import type Phaser from "phaser";
import { expectResponsiveCanvas } from "../../shared/mobile/e2eViewport";

declare global { interface Window { __qaGame: Phaser.Game } }

async function canvasPoint(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  const canvas = page.locator("canvas");
  const box = await canvas.boundingBox();
  const size = await canvas.evaluate((element) => {
    const c = element as HTMLCanvasElement;
    return { width: c.width, height: c.height };
  });
  if (!box || !size.width || !size.height) throw new Error("canvas bounds unavailable");
  return {
    x: box.x + (x / size.width) * box.width,
    y: box.y + (y / size.height) * box.height,
  };
}

async function tapGamePoint(page: Page, x: number, y: number): Promise<void> {
  const point = await canvasPoint(page, x, y);
  await page.mouse.click(point.x, point.y);
}

async function touchGamePoint(page: Page, x: number, y: number): Promise<void> {
  const point = await canvasPoint(page, x, y);
  await page.touchscreen.tap(point.x, point.y);
}

async function enterBattleForVisualQa(page: Page, isolatePickups = false): Promise<void> {
  // The loadout requires landscape. Enter through the actual rotate/start flow,
  // then restore portrait for the battle-specific coverage below.
  const viewport = page.viewportSize();
  const rotated = !!viewport && viewport.height > viewport.width;
  if (rotated) {
    await page.setViewportSize({ width: viewport.height, height: viewport.width });
    await page.waitForTimeout(300);
  }
  try {
  if (isolatePickups) {
    // Input tests use a stable battle fixture; pickup/overlay behavior has its own test.
    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      Reflect.set(scene, "spawnWavePickups", () => undefined);
    });
  }
  // visualqa=battle では GameScene の型選択を「連撃の型」に固定して自動通過する。
  // LoadoutScene の開始ボタンを押したあと、GameScene と player の生成完了まで待つ。
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const ready = await page.evaluate(() => {
      const game = window.__qaGame;
      return game.scene.isActive("GameScene") && !!Reflect.get(game.scene.getScene("GameScene"), "player");
    });
    if (ready) return;
    await tapGamePoint(page, 640, 420);
    try {
      await page.waitForFunction(() => {
        const game = window.__qaGame;
        return game.scene.isActive("GameScene") && !!Reflect.get(game.scene.getScene("GameScene"), "player");
      }, undefined, { timeout: 5_000 });
      return;
    } catch {
      // A click can land before the loadout button finishes its first layout on slower engines.
    }
  }
  throw new Error("GameScene did not start after three loadout attempts");
  } finally {
    if (rotated) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(300);
    }
  }
}

async function expectPlayableBattle(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => {
    const scene = window.__qaGame.scene.getScene("GameScene");
    return {
      status: Reflect.get(scene, "status"),
      stageBuff: Reflect.get(scene, "stageBuffOverlayVisible"),
      summon: Reflect.get(scene, "summonOverlayVisible"),
      tips: Reflect.get(scene, "tipsVisible"),
      physicsPaused: scene.physics.world.isPaused,
    };
  })).toEqual({ status: "playing", stageBuff: false, summon: false, tips: false, physicsPaused: false });
}

async function expectActionControlsClear(page: Page): Promise<void> {
  const layout = await page.evaluate(() => {
    const scene = window.__qaGame.scene.getScene("GameScene");
    const names = ["attack", "up", "skill", "guard", "ougi"].map(value => `side-action-${value}`);
    const find = (nodes: Phaser.GameObjects.GameObject[], name: string): Phaser.GameObjects.GameObject | undefined => {
      for (const node of nodes) {
        if (node.name === name) return node;
        if (node.type === "Container") {
          const nested = find((node as Phaser.GameObjects.Container).list, name);
          if (nested) return nested;
        }
      }
      return undefined;
    };
    const controls = names.map(name => {
      const node = find(scene.children.list, name) as Phaser.GameObjects.Container | undefined;
      if (!node) throw new Error(`${name} is missing`);
      const bounds = node.getBounds();
      return { name, left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom, centerX: bounds.centerX, centerY: bounds.centerY, radius: Math.max(bounds.width, bounds.height) / 2 };
    });
    return { controls, width: window.__qaGame.canvas.width, height: window.__qaGame.canvas.height };
  });

  for (const control of layout.controls) {
    expect(control.left, `${control.name} left safe area`).toBeGreaterThanOrEqual(6);
    expect(control.right, `${control.name} right safe area`).toBeLessThanOrEqual(layout.width - 6);
    expect(control.top, `${control.name} top safe area`).toBeGreaterThanOrEqual(6);
    expect(control.bottom, `${control.name} bottom safe area`).toBeLessThanOrEqual(layout.height - 6);
  }
  for (let i = 0; i < layout.controls.length; i += 1) {
    for (let j = i + 1; j < layout.controls.length; j += 1) {
      const a = layout.controls[i];
      const b = layout.controls[j];
      const distance = Math.hypot(a.centerX - b.centerX, a.centerY - b.centerY);
      expect(distance, `${a.name} must not overlap ${b.name}`).toBeGreaterThanOrEqual(a.radius + b.radius);
    }
  }
}

async function exposeQaGame(page: Page): Promise<void> {
  await page.route(/\/src\/main\.ts(?:\?.*)?$/, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\nwindow.__qaGame = game;` });
  });
}

test.beforeEach(async ({ page }) => {
  await exposeQaGame(page);
  await page.goto("/");
  const canvas = page.locator("canvas");
  try {
    await canvas.waitFor({ timeout: 10_000 });
  } catch {
    // WebKit can reach the first cold Vite document before its transformed
    // module has finished loading. Retry the navigation once, while keeping
    // the normal per-test timeout and the same visible-canvas requirement.
    await page.reload();
    await canvas.waitFor({ timeout: 15_000 });
  }
  await page.waitForFunction(() => !!window.__qaGame);
  await page.waitForTimeout(500); // 初回描画待ち
});

test("representative phone and tablet sizes preserve the canvas", async ({ page }) => {
  await expectResponsiveCanvas(page);
});

test.describe("landscape loadout readability", () => {
  test.use({ hasTouch: true, viewport: { width: 844, height: 390 } });

  test("uses the battle aspect ratio and keeps supplementary text readable", async ({ page }) => {
    await expect.poll(() => page.locator("canvas").evaluate(node => (node as HTMLCanvasElement).height)).toBe(450);
    const result = await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("LoadoutScene");
      const sizes = scene.children.list
        .filter(node => node.type === "Text" && (node as Phaser.GameObjects.Text).visible)
        .map(node => Number.parseFloat(String((node as Phaser.GameObjects.Text).style.fontSize)));
      const canvas = window.__qaGame.canvas;
      const scale = canvas.getBoundingClientRect().height / canvas.height;
      return { minLogical: Math.min(...sizes), minPhysical: Math.min(...sizes) * scale };
    });
    expect(result.minLogical).toBeGreaterThanOrEqual(17);
    expect(result.minPhysical).toBeGreaterThanOrEqual(14);
    await page.locator("canvas").screenshot({ path: "e2e/screenshots/side-loadout-844x390.png", animations: "disabled" });
  });
});

test.describe("English localization", () => {
  test.use({ hasTouch: true });

  test("English fallback localizes loadout and battle HUD", async ({ page }) => {
    await page.goto("/?lang=en");
    await page.waitForFunction(() => !!window.__qaGame);
    await expect.poll(async () => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("LoadoutScene");
      const collect = (nodes: Phaser.GameObjects.GameObject[], out: string[] = []): string[] => {
        for (const node of nodes) {
          if (node.type === "Text") out.push((node as Phaser.GameObjects.Text).text);
          if (node.type === "Container") collect((node as Phaser.GameObjects.Container).list, out);
        }
        return out;
      };
      const labels = collect(scene.children.list);
      return labels.some(label => label.includes("Blade Woods"))
        && labels.some(label => label.includes("Loadout"))
        && labels.includes("▶ Start Run");
    })).toBe(true);

    await page.goto("/?visualqa=battle&lang=en");
    await page.waitForFunction(() => !!window.__qaGame);
    await enterBattleForVisualQa(page);
    await expect.poll(() => page.evaluate(() => window.__qaGame.scene.isActive("GameScene"))).toBe(true);
    const lang = await page.evaluate(() => Reflect.get(window.__qaGame.scene.getScene("GameScene"), "lang"));
    expect(lang).toBe("en");
  });
});

test("ゲームが起動して canvas が表示される", async ({ page }) => {
  await expect(page.locator("canvas")).toBeVisible();
  await page.screenshot({ path: "e2e/screenshots/game.png" });
});

test("右キーでプレイヤーが移動する（画面が変化する）", async ({ page }) => {
  await page.goto("/?visualqa=battle");
  await page.waitForFunction(() => !!window.__qaGame);
  await enterBattleForVisualQa(page);
  const beforeX = await page.evaluate(() => {
    const scene = window.__qaGame.scene.getScene("GameScene");
    return (Reflect.get(scene, "player") as Phaser.Physics.Arcade.Sprite).x;
  });
  await page.keyboard.down("ArrowRight");
  await expect.poll(() => page.evaluate(() => {
    const scene = window.__qaGame.scene.getScene("GameScene");
    return (Reflect.get(scene, "cursors") as Phaser.Types.Input.Keyboard.CursorKeys).right.isDown;
  })).toBe(true);
  await expect.poll(() => page.evaluate(() => {
    const scene = window.__qaGame.scene.getScene("GameScene");
    return (Reflect.get(scene, "player") as Phaser.Physics.Arcade.Sprite).x;
  })).toBeGreaterThan(beforeX);
  await page.keyboard.up("ArrowRight");
  await expect.poll(() => page.evaluate(() => {
    const scene = window.__qaGame.scene.getScene("GameScene");
    return (Reflect.get(scene, "cursors") as Phaser.Types.Input.Keyboard.CursorKeys).right.isDown;
  })).toBe(false);
});

test("攻撃キー(X)で剣の演出が表示される", async ({ page }) => {
  const canvas = page.locator("canvas");
  const before = await canvas.screenshot();
  await page.keyboard.press("x");
  await page.waitForTimeout(80); // 攻撃判定の有効時間内
  const after = await canvas.screenshot();
  expect(before.equals(after)).toBe(false);
});

test.describe("phone visual QA", () => {
  test.use({ hasTouch: true });

  test("visual QA: phone portrait battle 390x844", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?visualqa=battle");
    await page.locator("canvas").waitFor();
    await page.waitForTimeout(500);
    await enterBattleForVisualQa(page);
    await expectActionControlsClear(page);
    await page.locator("canvas").screenshot({
      path: "e2e/screenshots/side-portrait-battle-390x844.png",
      animations: "disabled",
    });
  });

  test("visual QA: phone landscape battle 844x390", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto("/?visualqa=battle");
    await page.locator("canvas").waitFor();
    await page.waitForTimeout(500);
    await enterBattleForVisualQa(page);
    await expectActionControlsClear(page);
    await page.locator("canvas").screenshot({
      path: "e2e/screenshots/side-landscape-battle-844x390.png",
      animations: "disabled",
    });
  });

  test("mock battle view has one owner and legacy rollback remains available", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto("/?visualqa=battle");
    await page.locator("canvas").waitFor();
    await page.waitForFunction(() => !!window.__qaGame);
    await enterBattleForVisualQa(page);

    const modern = await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      return scene.children.list.filter(child => child.name === "side-mock-battle-view").length;
    });
    expect(modern).toBe(1);

    await page.goto("/?visualqa=battle&legacyView=1");
    await page.waitForFunction(() => !!window.__qaGame);
    await enterBattleForVisualQa(page);
    const legacy = await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      return scene.children.list.some(child => child.name === "side-mock-battle-view");
    });
    expect(legacy).toBe(false);
  });

  test("direct drag moves the hero without a fixed directional pad", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?visualqa=battle");
    await page.waitForFunction(() => !!window.__qaGame);
    await enterBattleForVisualQa(page, true);
    await expectPlayableBattle(page);

    const controls = await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const mock = scene.children.getByName("side-mock-battle-view") as Phaser.GameObjects.Container;
      const names: string[] = [];
      const labels: string[] = [];
      const visit = (nodes: Phaser.GameObjects.GameObject[]) => nodes.forEach(node => {
        if (node.name) names.push(node.name);
        if (node.type === "Text" && "text" in node) labels.push((node as Phaser.GameObjects.Text).text);
        if (node.type === "Container") visit((node as Phaser.GameObjects.Container).list);
      });
      visit(mock.list);
      return { names, labels };
    });
    expect(controls.names).toContain("direct-move-zone");
    expect(controls.labels).toContain("左側をドラッグして移動");
    expect(controls.labels).not.toEqual(expect.arrayContaining(["←", "→", "↑", "↓"]));

    const beforeX = await page.evaluate(() => (Reflect.get(window.__qaGame.scene.getScene("GameScene"), "player") as Phaser.Physics.Arcade.Sprite).x);
    const dragStart = await canvasPoint(page, 70, 680);
    const dragEnd = await canvasPoint(page, 155, 680);
    const samples: unknown[] = [];
    const sample = async (phase: string) => {
      const state = await page.evaluate(() => {
        const scene = window.__qaGame.scene.getScene("GameScene");
        const player = Reflect.get(scene, "player") as Phaser.Physics.Arcade.Sprite;
        const body = player.body as Phaser.Physics.Arcade.Body;
        const cursors = Reflect.get(scene, "cursors") as Phaser.Types.Input.Keyboard.CursorKeys;
        return {
          x: player.x, y: player.y, velocity: { x: body.velocity.x, y: body.velocity.y },
          bodyEnabled: body.enable, physicsPaused: scene.physics.world.isPaused,
          left: cursors.left.isDown, right: cursors.right.isDown,
          guardKey: (Reflect.get(scene, "guardKey") as Phaser.Input.Keyboard.Key).isDown,
          guarding: Reflect.get(scene, "guarding"), status: Reflect.get(scene, "status"),
          styleChoosing: Reflect.get(scene, "styleChoosing"), tipsVisible: Reflect.get(scene, "tipsVisible"),
          summonOverlayVisible: Reflect.get(scene, "summonOverlayVisible"),
          stageBuffOverlayVisible: Reflect.get(scene, "stageBuffOverlayVisible"),
          sceneActive: scene.sys.isActive(), scenePaused: scene.sys.isPaused(),
          frame: scene.game.loop.frame, time: scene.time.now,
          visibility: document.visibilityState, focused: document.hasFocus(),
          canvas: { width: scene.game.canvas.width, height: scene.game.canvas.height },
        };
      });
      samples.push({ phase, ...state });
      return state;
    };
    const artifact = `e2e/screenshots/side-drag-${testInfo.project.name || "chromium"}-${testInfo.repeatEachIndex}`;
    try {
      await sample("before-drag");
      await page.mouse.move(dragStart.x, dragStart.y);
      await page.mouse.down();
      await page.mouse.move(dragEnd.x, dragEnd.y, { steps: 4 });
      await expect.poll(async () => (await sample("held-input")).right).toBe(true);
      await expect.poll(async () => (await sample("moving")).x).toBeGreaterThan(beforeX + 4);
      await page.mouse.up();
      await expect.poll(async () => Math.abs((await sample("released")).velocity.x)).toBeLessThan(1);
    } catch (error) {
      await mkdir("e2e/screenshots", { recursive: true });
      await page.screenshot({ path: `${artifact}.png` }).catch(() => undefined);
      throw error;
    } finally {
      await mkdir("e2e/screenshots", { recursive: true });
      const path = `${artifact}.json`;
      await writeFile(path, JSON.stringify({ beforeX, dragStart, dragEnd, viewport: page.viewportSize(), samples }, null, 2));
      await testInfo.attach("drag-state", { path, contentType: "application/json" });
    }

    // A second finger must not steal the active drag. Releasing the owner
    // clears movement even if another pointer is still present.
    const multiTouchState = await page.evaluate(async () => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const mock = scene.children.getByName("side-mock-battle-view") as Phaser.GameObjects.Container;
      const findNamed = (nodes: Phaser.GameObjects.GameObject[]): Phaser.GameObjects.GameObject | undefined => {
        for (const node of nodes) {
          if (node.name === "direct-move-zone") return node;
          if (node.type === "Container") {
            const nested = findNamed((node as Phaser.GameObjects.Container).list);
            if (nested) return nested;
          }
        }
        return undefined;
      };
      const directZone = findNamed(mock.list) as Phaser.GameObjects.Zone;
      const first = { id: 41, x: 50, y: 680 } as Phaser.Input.Pointer;
      const second = { id: 42, x: 155, y: 680 } as Phaser.Input.Pointer;
      directZone.emit("pointerdown", first);
      directZone.emit("pointerdown", second);
      scene.input.emit("pointermove", { ...second, x: 190 });
      const right = (Reflect.get(scene, "cursors") as Phaser.Types.Input.Keyboard.CursorKeys).right;
      const afterSecond = right.isDown;
      scene.input.emit("pointermove", { ...first, x: 140 });
      const afterOwner = right.isDown;
      scene.input.emit("pointerup", first);
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const afterRelease = right.isDown;
      return { afterSecond, afterOwner, afterRelease };
    });
    expect(multiTouchState).toEqual({ afterSecond: false, afterOwner: true, afterRelease: false });

    // Browser cancellation and orientation rebuilds must never leave movement held.
    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const mock = scene.children.getByName("side-mock-battle-view") as Phaser.GameObjects.Container;
      const findNamed = (nodes: Phaser.GameObjects.GameObject[]): Phaser.GameObjects.GameObject | undefined => {
        for (const node of nodes) {
          if (node.name === "direct-move-zone") return node;
          if (node.type === "Container") {
            const nested = findNamed((node as Phaser.GameObjects.Container).list);
            if (nested) return nested;
          }
        }
        return undefined;
      };
      const directZone = findNamed(mock.list) as Phaser.GameObjects.Zone;
      const pointer = { id: 51, x: 70, y: 680 } as Phaser.Input.Pointer;
      directZone.emit("pointerdown", pointer);
      scene.input.emit("pointermove", { ...pointer, x: 155 });
    });
    await expect.poll(() => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      return (Reflect.get(scene, "cursors") as Phaser.Types.Input.Keyboard.CursorKeys).right.isDown;
    })).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointercancel")));
    await expect.poll(() => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      return (Reflect.get(scene, "cursors") as Phaser.Types.Input.Keyboard.CursorKeys).right.isDown;
    })).toBe(false);

    await page.setViewportSize({ width: 844, height: 390 });
    await expect.poll(() => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const mock = scene.children.getByName("side-mock-battle-view") as Phaser.GameObjects.Container;
      const countNamed = (nodes: Phaser.GameObjects.GameObject[]): number => nodes.reduce((count, node) =>
        count + (node.name === "direct-move-zone" ? 1 : 0)
          + (node.type === "Container" ? countNamed((node as Phaser.GameObjects.Container).list) : 0), 0);
      return countNamed(mock.list);
    })).toBe(1);

    const keyboardBefore = await page.evaluate(() => (Reflect.get(window.__qaGame.scene.getScene("GameScene"), "player") as Phaser.Physics.Arcade.Sprite).x);
    await page.keyboard.down("ArrowRight");
    await expect.poll(() => page.evaluate(() => (Reflect.get(window.__qaGame.scene.getScene("GameScene"), "player") as Phaser.Physics.Arcade.Sprite).x)).toBeGreaterThan(keyboardBefore + 4);
    await page.keyboard.up("ArrowRight");
  });
  test("visual QA: normal agile and tank use distinct art", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto("/?visualqa=battle");
    await page.locator("canvas").waitFor();
    await page.waitForFunction(() => !!window.__qaGame);
    await enterBattleForVisualQa(page);
    const keys = await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const current = Reflect.get(scene, "enemies") as Array<{ sprite: Phaser.Physics.Arcade.Sprite }>;
      current.forEach(enemy => {
        enemy.sprite.setVisible(false);
        const body = enemy.sprite.body as Phaser.Physics.Arcade.Body;
        body.enable = false;
      });
      Reflect.set(scene, "enemies", []);
      const player = Reflect.get(scene, "player") as Phaser.Physics.Arcade.Sprite;
      player.setVisible(false);
      const scrollY = scene.cameras.main.scrollY;
      scene.cameras.main.stopFollow();
      scene.cameras.main.setScroll(0, scrollY);
      const spawn = Reflect.get(scene, "spawnEnemy");
      const specs = [
        { type: "normal", health: 3, defense: 0, speedMul: 1 },
        { type: "agile", health: 2, defense: 0, speedMul: 1.8 },
        { type: "tank", health: 7, defense: 2, speedMul: 0.6 },
      ];
      [250, 390, 530].forEach((x, i) => spawn.call(scene, 2, specs[i], x, i));
      scene.physics.pause();
      return (Reflect.get(scene, "enemies") as Array<{ sprite: Phaser.Physics.Arcade.Sprite }>)
        .map(enemy => enemy.sprite.texture.key);
    });
    expect(keys).toEqual(["goblin-art", "goblin-agile-art", "goblin-tank-art"]);
    await page.waitForTimeout(250);
    await page.locator("canvas").screenshot({
      path: "e2e/screenshots/side-enemy-variants-844x390.png",
      animations: "disabled",
    });
  });

  test("approved forest, hero, and boss remain separate live game objects", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto("/?visualqa=battle");
    await page.locator("canvas").waitFor();
    await page.waitForFunction(() => !!window.__qaGame);
    await enterBattleForVisualQa(page);

    const sceneState = await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const current = Reflect.get(scene, "enemies") as Array<{
        sprite: Phaser.Physics.Arcade.Sprite;
      }>;
      current.forEach(enemy => enemy.sprite.destroy());
      Reflect.set(scene, "enemies", []);
      Reflect.set(scene, "wave", 5);
      Reflect.get(scene, "spawnWave").call(scene, 5);

      const player = Reflect.get(scene, "player") as Phaser.Physics.Arcade.Sprite;
      const enemies = Reflect.get(scene, "enemies") as Array<{
        sprite: Phaser.Physics.Arcade.Sprite;
        boss: boolean;
      }>;
      const boss = enemies.find(enemy => enemy.boss);
      if (!boss) throw new Error("wave 5 boss was not spawned");

      scene.cameras.main.stopFollow();
      scene.cameras.main.setScroll(0, 0);
      player.setPosition(300, 430).setVisible(true);
      boss.sprite.setPosition(610, 400).setVisible(true);
      scene.physics.pause();

      const background = scene.children.list.find(child =>
        child.type === "Image"
        && (child as Phaser.GameObjects.Image).texture.key === "sf-approved-forest-battle-v2");
      const body = boss.sprite.body as Phaser.Physics.Arcade.Body;
      return {
        textures: {
          background: scene.textures.exists("sf-approved-forest-battle-v2"),
          heroIdle: scene.textures.exists("sf-approved-hero-idle-v3"),
          heroRun: scene.textures.exists("sf-approved-hero-run-v3"),
          heroAttack: scene.textures.exists("sf-approved-hero-attack-v3"),
          boss: scene.textures.exists("sf-approved-boss-ogre-v2"),
        },
        backgroundIsSeparate: !!background,
        playerTexture: player.texture.key,
        bossTexture: boss.sprite.texture.key,
        bossBody: { width: body.width, height: body.height, enabled: body.enable },
      };
    });

    expect(sceneState).toEqual({
      textures: { background: true, heroIdle: true, heroRun: true, heroAttack: true, boss: true },
      backgroundIsSeparate: true,
      playerTexture: "hero-art",
      bossTexture: "forest-guardian-art",
      bossBody: { width: 27, height: 45, enabled: true },
    });
    await page.waitForTimeout(100);
    await page.locator("canvas").screenshot({
      path: "e2e/screenshots/side-approved-boss-battle-v2-844x390.png",
      animations: "disabled",
    });
  });

  test("hero switches idle, run, attack, guard, and hurt poses without moving the live hitbox", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 700 });
    await page.goto("/?visualqa=battle");
    await page.locator("canvas").waitFor();
    await page.waitForFunction(() => !!window.__qaGame);
    await enterBattleForVisualQa(page);
    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const enemies = Reflect.get(scene, "enemies") as Array<{
        sprite: Phaser.Physics.Arcade.Sprite;
      }>;
      // This test owns hero presentation, not combat timing. Keep the live
      // wave registered while removing enemy contact that can lock the hurt
      // pose during a slower WebKit keypress sequence.
      enemies.forEach(({ sprite }) => {
        const body = sprite.body as Phaser.Physics.Arcade.Body;
        body.enable = false;
        sprite.setVisible(false);
      });
      Reflect.set(scene, "playerPoseLockedUntil", 0);
    });

    const readPose = () => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const player = Reflect.get(scene, "player") as Phaser.Physics.Arcade.Sprite;
      const body = player.body as Phaser.Physics.Arcade.Body;
      return {
        texture: player.texture.key,
        body: { width: body.width, height: body.height, bottom: Math.round(body.bottom) },
        guarding: Reflect.get(scene, "guarding") as boolean,
      };
    });

    await expect.poll(() => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const player = Reflect.get(scene, "player") as Phaser.Physics.Arcade.Sprite;
      return (player.body as Phaser.Physics.Arcade.Body).blocked.down;
    })).toBe(true);
    await page.locator("canvas").focus();
    await expect.poll(readPose).toMatchObject({ texture: "hero-art", body: { width: 27, height: 48 } });
    const idle = await readPose();

    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const cursors = Reflect.get(scene, "cursors") as Phaser.Types.Input.Keyboard.CursorKeys;
      scene.input.keyboard!.enabled = true;
      cursors.right.enabled = true;
      cursors.right.reset();
    });
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
    await page.keyboard.down("ArrowRight");
    await expect.poll(() => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const cursors = Reflect.get(scene, "cursors") as Phaser.Types.Input.Keyboard.CursorKeys;
      return cursors.right.isDown;
    })).toBe(true);
    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      Reflect.get(scene, "handleMovement").call(scene);
    });
    await expect.poll(readPose).toMatchObject({ texture: "hero-run-art" });
    const running = await readPose();
    await page.locator("canvas").screenshot({
      path: "e2e/screenshots/side-approved-hero-run-v3-800x600.png",
      animations: "disabled",
    });

    await page.keyboard.up("ArrowRight");
    await expect.poll(() => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const cursors = Reflect.get(scene, "cursors") as Phaser.Types.Input.Keyboard.CursorKeys;
      return cursors.right.isDown;
    })).toBe(false);
    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      Reflect.get(scene, "handleMovement").call(scene);
    });
    await expect.poll(readPose, { timeout: 2_000 }).toMatchObject({ texture: "hero-art" });

    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const attackKey = Reflect.get(scene, "attackKey") as Phaser.Input.Keyboard.Key;
      attackKey.reset();
      attackKey.enabled = true;
    });
    await page.keyboard.down("x");
    await expect.poll(() => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      return (Reflect.get(scene, "attackKey") as Phaser.Input.Keyboard.Key).isDown;
    })).toBe(true);
    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      Reflect.get(scene, "handleAttack").call(scene, scene.time.now);
    });
    await expect.poll(readPose).toMatchObject({ texture: "hero-attack-art" });
    const attackFx = await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      return scene.children.list.filter(child => child.name === "side-slash-afterimage").length;
    });
    expect(attackFx).toBeGreaterThan(0);
    await page.locator("canvas").screenshot({
      path: "e2e/screenshots/side-approved-hero-attack-v3-800x600.png",
      animations: "disabled",
    });
    await page.keyboard.up("x");
    await expect.poll(readPose, { timeout: 2_000 }).toMatchObject({ texture: "hero-art" });

    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const guardKey = Reflect.get(scene, "guardKey") as Phaser.Input.Keyboard.Key;
      guardKey.reset();
      guardKey.enabled = true;
    });
    await page.keyboard.down("Shift");
    await expect.poll(() => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      return (Reflect.get(scene, "guardKey") as Phaser.Input.Keyboard.Key).isDown;
    })).toBe(true);
    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      Reflect.get(scene, "handleGuard").call(scene);
    });
    await expect.poll(readPose).toMatchObject({ texture: "hero-art", guarding: true });
    await page.keyboard.up("Shift");
    await expect.poll(() => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      return (Reflect.get(scene, "guardKey") as Phaser.Input.Keyboard.Key).isDown;
    })).toBe(false);
    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      Reflect.get(scene, "handleGuard").call(scene);
      const player = Reflect.get(scene, "player") as Phaser.Physics.Arcade.Sprite;
      Reflect.get(scene, "playPlayerDamageFx").call(scene, player.x + 100);
    });
    await expect.poll(readPose).toMatchObject({ texture: "hero-hurt-art" });
    await expect.poll(readPose, { timeout: 2_000 }).toMatchObject({ texture: "hero-art" });

    for (const pose of [idle, running]) {
      expect(pose.body.width).toBe(27);
      expect(pose.body.height).toBe(48);
      expect(Math.abs(pose.body.bottom - idle.body.bottom)).toBeLessThanOrEqual(3);
    }
  });

  test("melee range endpoint visually reaches the live boss and deals damage", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 700 });
    await page.goto("/?visualqa=battle");
    await page.locator("canvas").waitFor();
    await page.waitForFunction(() => !!window.__qaGame);
    await enterBattleForVisualQa(page);

    const before = await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const current = Reflect.get(scene, "enemies") as Array<{
        sprite: Phaser.Physics.Arcade.Sprite;
      }>;
      current.forEach(enemy => enemy.sprite.destroy());
      Reflect.set(scene, "enemies", []);
      const player = Reflect.get(scene, "player") as Phaser.Physics.Arcade.Sprite;
      const state = Reflect.get(scene, "playerState") as Record<string, unknown>;
      Reflect.set(scene, "playerState", {
        ...state,
        facing: 1,
        equippedWeapon: "melee",
        customWeapons: {},
        attackingUntil: 0,
        lastAttackAt: -100_000,
        ougiActiveUntil: 0,
        hiougiActiveUntil: 0,
        skillActiveUntil: 0,
      });
      Reflect.get(scene, "spawnWave").call(scene, 5);
      const boss = (Reflect.get(scene, "enemies") as Array<{
        sprite: Phaser.Physics.Arcade.Sprite;
        state: { health: number };
        boss: boolean;
      }>).find(enemy => enemy.boss);
      if (!boss) throw new Error("wave 5 boss was not spawned");
      scene.cameras.main.stopFollow();
      scene.cameras.main.setScroll(0, 0);
      player.setPosition(300, 430).setVisible(true);
      boss.sprite.setPosition(390, 430).setVisible(true);
      const playerBody = player.body as Phaser.Physics.Arcade.Body;
      const bossBody = boss.sprite.body as Phaser.Physics.Arcade.Body;
      playerBody.setAllowGravity(false).setVelocity(0, 0);
      bossBody.setAllowGravity(false).setVelocity(0, 0);
      playerBody.moves = false;
      bossBody.moves = false;
      playerBody.updateFromGameObject();
      bossBody.updateFromGameObject();
      return { health: boss.state.health, distance: boss.sprite.x - player.x };
    });

    // Drive the same Phaser key object and attack handler in one browser task.
    // WebKit/Linux can otherwise consume JustDown during the frame between the
    // synthetic setup and the keyboard event, making this geometry test race.
    await page.waitForTimeout(50);
    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const attackKey = Reflect.get(scene, "attackKey") as Phaser.Input.Keyboard.Key;
      attackKey.onDown(new KeyboardEvent("keydown", { key: "x", code: "KeyX" }));
      Reflect.get(scene, "handleAttack").call(scene, scene.time.now);
    });
    await expect.poll(() => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const boss = (Reflect.get(scene, "enemies") as Array<{
        state: { health: number };
        boss: boolean;
      }>).find(enemy => enemy.boss);
      return boss?.state.health ?? Number.POSITIVE_INFINITY;
    })).toBeLessThan(before.health);
    const after = await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const player = Reflect.get(scene, "player") as Phaser.Physics.Arcade.Sprite;
      const boss = (Reflect.get(scene, "enemies") as Array<{
        sprite: Phaser.Physics.Arcade.Sprite;
        state: { health: number };
        boss: boolean;
      }>).find(enemy => enemy.boss);
      if (!boss) throw new Error("wave 5 boss disappeared");
      return {
        health: boss.state.health,
        heroPose: player.texture.key,
        slashVisible: scene.children.list.some(child =>
          child.type === "Image"
          && (child as Phaser.GameObjects.Image).texture.key === "combat-slash-fx"),
      };
    });
    expect(before.distance).toBe(90);
    expect(after.health).toBeLessThan(before.health);
    expect(after).toMatchObject({ heroPose: "hero-attack-art", slashVisible: true });
    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const attackKey = Reflect.get(scene, "attackKey") as Phaser.Input.Keyboard.Key;
      attackKey.onUp(new KeyboardEvent("keyup", { key: "x", code: "KeyX" }));
    });
    await page.locator("canvas").screenshot({
      path: "e2e/screenshots/side-approved-boss-melee-contact-v2-800x600.png",
      animations: "disabled",
    });
    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const player = Reflect.get(scene, "player") as Phaser.Physics.Arcade.Sprite;
      const boss = (Reflect.get(scene, "enemies") as Array<{
        sprite: Phaser.Physics.Arcade.Sprite;
        boss: boolean;
      }>).find(enemy => enemy.boss);
      if (!boss) throw new Error("wave 5 boss disappeared");
      const debug = scene.add.graphics().setDepth(100);
      for (const sprite of [player, boss.sprite]) {
        const body = sprite.body as Phaser.Physics.Arcade.Body;
        debug.lineStyle(3, 0xff3158, 1).strokeRect(body.x, body.y, body.width, body.height);
        debug.fillStyle(0x31f0ff, 1).fillCircle(sprite.x, sprite.y, 4);
      }
    });
    await page.locator("canvas").screenshot({
      path: "e2e/screenshots/side-approved-boss-melee-contact-debug-v2-800x600.png",
      animations: "disabled",
    });
  });

  test("visual QA: attack pose and slash read clearly", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto("/?visualqa=battle");
    await page.locator("canvas").waitFor();
    await page.waitForFunction(() => !!window.__qaGame);
    await enterBattleForVisualQa(page);
    const attackFx = await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const camera = scene.cameras.main;
      const player = Reflect.get(scene, "player") as Phaser.Physics.Arcade.Sprite;
      camera.stopFollow();
      player.setPosition(camera.scrollX + 400, camera.scrollY + 300).setVisible(true);
      Reflect.get(scene, "spawnAttackFx").call(scene, {
        kind: "melee",
        range: 110,
        attackWindowMs: 220,
      });
      scene.physics.pause();
      return {
        texture: scene.textures.exists("combat-slash-fx"),
        sprite: scene.children.list.some(child =>
          child.type === "Image" &&
          (child as Phaser.GameObjects.Image).texture.key === "combat-slash-fx"),
        heroPose: player.texture.key,
      };
    });
    expect(attackFx).toEqual({ texture: true, sprite: true, heroPose: "hero-attack-art" });
    await page.waitForTimeout(35);
    await page.locator("canvas").screenshot({
      path: "e2e/screenshots/side-attack-pose-844x390.png",
      animations: "disabled",
    });
  });

  test("dedicated hit sprite appears for player damage", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto("/?visualqa=battle");
    await page.locator("canvas").waitFor();
    await page.waitForFunction(() => !!window.__qaGame);
    await enterBattleForVisualQa(page);

    const hitFx = await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const player = Reflect.get(scene, "player") as Phaser.Physics.Arcade.Sprite;
      Reflect.get(scene, "playPlayerDamageFx").call(scene, player.x + 100);
      return {
        texture: scene.textures.exists("combat-hit-fx"),
        sprite: scene.children.list.some(child =>
          child.type === "Image" &&
          (child as Phaser.GameObjects.Image).texture.key === "combat-hit-fx"),
        heroPose: player.texture.key,
      };
    });
    expect(hitFx).toEqual({ texture: true, sprite: true, heroPose: "hero-hurt-art" });
    await page.waitForTimeout(45);
    await page.locator("canvas").screenshot({
      path: "e2e/screenshots/side-player-hit-sprite-844x390.png",
      animations: "disabled",
    });
  });

  test("mobile guard button holds and releases guard state", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?visualqa=battle");
    await page.locator("canvas").waitFor();
    await page.waitForFunction(() => !!window.__qaGame);
    await enterBattleForVisualQa(page, true);
    await expectPlayableBattle(page);

    await page.evaluate(() => {
      window.__qaGame.scene.getScene("GameScene").input.keyboard?.resetKeys();
    });
    await expect.poll(() => page.evaluate(() =>
      Reflect.get(window.__qaGame.scene.getScene("GameScene"), "crouching") as boolean
    )).toBe(false);

    const samples: unknown[] = [];
    const sample = async (phase: string) => {
      const state = await page.evaluate(() => {
        const scene = window.__qaGame.scene.getScene("GameScene");
        return {
          keyDown: (Reflect.get(scene, "guardKey") as Phaser.Input.Keyboard.Key).isDown,
          guarding: Reflect.get(scene, "guarding") as boolean,
          crouching: Reflect.get(scene, "crouching") as boolean,
          status: Reflect.get(scene, "status"),
          styleChoosing: Reflect.get(scene, "styleChoosing"),
          tipsVisible: Reflect.get(scene, "tipsVisible"),
          summonOverlayVisible: Reflect.get(scene, "summonOverlayVisible"),
          stageBuffOverlayVisible: Reflect.get(scene, "stageBuffOverlayVisible"),
          sceneActive: scene.sys.isActive(), scenePaused: scene.sys.isPaused(),
          frame: scene.game.loop.frame, time: scene.time.now,
          visibility: document.visibilityState, focused: document.hasFocus(),
          canvas: { width: scene.game.canvas.width, height: scene.game.canvas.height },
        };
      });
      samples.push({ phase, ...state });
      return state;
    };
    const guardPoint = await canvasPoint(page, 268, 756);
    const artifact = `e2e/screenshots/side-guard-${testInfo.project.name || "chromium"}-${testInfo.repeatEachIndex}`;
    try {
      expect((await sample("before-press")).stageBuffOverlayVisible).toBe(false);
      await page.mouse.move(guardPoint.x, guardPoint.y);
      await page.mouse.down();
      await expect.poll(async () => {
        const { keyDown, guarding, crouching } = await sample("held");
        return { keyDown, guarding, crouching };
      }).toEqual({ keyDown: true, guarding: true, crouching: false });
      await page.mouse.up();
      await expect.poll(async () => {
        const { keyDown, guarding } = await sample("released");
        return { keyDown, guarding };
      }).toEqual({ keyDown: false, guarding: false });
    } catch (error) {
      await mkdir("e2e/screenshots", { recursive: true });
      await page.screenshot({ path: `${artifact}.png` }).catch(() => undefined);
      throw error;
    } finally {
      await mkdir("e2e/screenshots", { recursive: true });
      const path = `${artifact}.json`;
      await writeFile(path, JSON.stringify({ guardPoint, viewport: page.viewportSize(), samples }, null, 2));
      await testInfo.attach("guard-state", { path, contentType: "application/json" });
    }
  });

  test("stage-buff selection resumes guard input", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?visualqa=battle");
    await page.waitForFunction(() => !!window.__qaGame);
    await enterBattleForVisualQa(page, true);
    await expectPlayableBattle(page);

    // Open the real production chooser, then use the visible card to resume play.
    await page.evaluate(() => Reflect.get(window.__qaGame.scene.getScene("GameScene"), "openStageBuffOverlay").call(
      window.__qaGame.scene.getScene("GameScene"),
    ));
    await expect.poll(() => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      return { visible: Reflect.get(scene, "stageBuffOverlayVisible"), paused: scene.physics.world.isPaused };
    })).toEqual({ visible: true, paused: true });
    const cards = await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const overlay = Reflect.get(scene, "stageBuffOverlay") as Phaser.GameObjects.Container;
      const texts = Reflect.get(scene, "stageBuffOverlayTexts") as Phaser.GameObjects.Text[];
      return overlay.list.filter((item): item is Phaser.GameObjects.Rectangle =>
        item.name.startsWith("stage-buff-card-"),
      ).map((card, i) => ({ x: card.x, y: card.y, left: card.x - card.width / 2,
        right: card.x + card.width / 2, textWidth: texts[i]?.width, textHeight: texts[i]?.height,
        cardWidth: card.width, cardHeight: card.height }));
    });
    expect(cards).toHaveLength(3);
    for (const card of cards) {
      expect(card.left).toBeGreaterThanOrEqual(0);
      expect(card.right).toBeLessThanOrEqual(450);
      expect(card.textWidth).toBeLessThan(card.cardWidth - 8);
      expect(card.textHeight).toBeLessThan(card.cardHeight - 8);
    }
    await testInfo.attach("stage-buff-portrait", { body: await page.screenshot(), contentType: "image/png" });

    const guardPoint = await canvasPoint(page, 268, 756);
    await page.mouse.move(guardPoint.x, guardPoint.y);
    await page.mouse.down();
    await expect.poll(() => page.evaluate(() =>
      (Reflect.get(window.__qaGame.scene.getScene("GameScene"), "guardKey") as Phaser.Input.Keyboard.Key).isDown
    )).toBe(true);
    const frame = await page.evaluate(() => window.__qaGame.loop.frame);
    await expect.poll(() => page.evaluate(() => window.__qaGame.loop.frame)).toBeGreaterThan(frame + 2);
    expect(await page.evaluate(() => Reflect.get(window.__qaGame.scene.getScene("GameScene"), "guarding"))).toBe(false);
    await page.mouse.up();

    await tapGamePoint(page, cards[0].x, cards[0].y);
    await expectPlayableBattle(page);
    await page.evaluate(() => window.__qaGame.scene.getScene("GameScene").input.keyboard?.resetKeys());
    await page.mouse.move(guardPoint.x, guardPoint.y);
    await page.mouse.down();
    await expect.poll(() => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      return { keyDown: (Reflect.get(scene, "guardKey") as Phaser.Input.Keyboard.Key).isDown, guarding: Reflect.get(scene, "guarding") };
    })).toEqual({ keyDown: true, guarding: true });
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      return { keyDown: (Reflect.get(scene, "guardKey") as Phaser.Input.Keyboard.Key).isDown, guarding: Reflect.get(scene, "guarding") };
    })).toEqual({ keyDown: false, guarding: false });
  });

  test("stage-buff chooser stays selectable after rotation", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?visualqa=battle");
    await page.waitForFunction(() => !!window.__qaGame);
    await enterBattleForVisualQa(page, true);
    await expectPlayableBattle(page);
    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      Reflect.get(scene, "openStageBuffOverlay").call(scene);
    });
    await page.setViewportSize({ width: 844, height: 390 });
    await expect.poll(() => page.evaluate(() => window.__qaGame.scale.gameSize.width)).toBe(800);
    await expect.poll(() => page.locator("canvas").evaluate(canvas => (canvas as HTMLCanvasElement).width)).toBe(800);
    const firstFrame = await page.evaluate(() => window.__qaGame.loop.frame);
    await expect.poll(() => page.evaluate(() => window.__qaGame.loop.frame)).toBeGreaterThan(firstFrame + 2);
    const state = await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const overlay = Reflect.get(scene, "stageBuffOverlay") as Phaser.GameObjects.Container;
      const texts = Reflect.get(scene, "stageBuffOverlayTexts") as Phaser.GameObjects.Text[];
      const cards = overlay.list.filter((item): item is Phaser.GameObjects.Rectangle =>
        item.name.startsWith("stage-buff-card-"),
      );
      return { visible: Reflect.get(scene, "stageBuffOverlayVisible"), paused: scene.physics.world.isPaused,
        cards: cards.map((card, i) => ({ x: card.x, y: card.y, left: card.x - card.width / 2,
          right: card.x + card.width / 2, textWidth: texts[i]?.width, textHeight: texts[i]?.height,
          cardWidth: card.width, cardHeight: card.height })) };
    });
    expect(state.visible).toBe(true);
    expect(state.paused).toBe(true);
    expect(state.cards).toHaveLength(3);
    for (const card of state.cards) {
      expect(card.left).toBeGreaterThanOrEqual(0);
      expect(card.right).toBeLessThanOrEqual(800);
      expect(card.textWidth).toBeLessThan(card.cardWidth - 8);
      expect(card.textHeight).toBeLessThan(card.cardHeight - 8);
    }
    await testInfo.attach("stage-buff-landscape", { body: await page.screenshot(), contentType: "image/png" });
    await tapGamePoint(page, state.cards[1].x, state.cards[1].y);
    await expectPlayableBattle(page);
  });

  test("stage-buff chooser accepts a real touch on a portrait phone", async ({ browser }) => {
    const context = await browser.newContext({
      baseURL: "http://localhost:15174",
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    try {
      const page = await context.newPage();
      await exposeQaGame(page);
      await page.goto("/?visualqa=battle");
      await page.waitForFunction(() => !!window.__qaGame);
      await enterBattleForVisualQa(page, true);
      await expectPlayableBattle(page);
      const card = await page.evaluate(() => {
        const scene = window.__qaGame.scene.getScene("GameScene");
        Reflect.get(scene, "openStageBuffOverlay").call(scene);
        const overlay = Reflect.get(scene, "stageBuffOverlay") as Phaser.GameObjects.Container;
        const first = overlay.list.find(item => item.name === "stage-buff-card-0") as Phaser.GameObjects.Rectangle;
        return { x: first.x, y: first.y };
      });
      await expect.poll(() => page.evaluate(() => Reflect.get(window.__qaGame.scene.getScene("GameScene"), "stageBuffOverlayVisible"))).toBe(true);
      await touchGamePoint(page, card.x, card.y);
      await expectPlayableBattle(page);
    } finally {
      await context.close();
    }
  });

  test("visual QA: game over hides touch controls", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto("/?visualqa=battle");
    await page.locator("canvas").waitFor();
    await page.waitForFunction(() => !!window.__qaGame);
    await enterBattleForVisualQa(page);
    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const state = Reflect.get(scene, "playerState") as Record<string, unknown>;
      Reflect.set(scene, "playerState", { ...state, health: 0 });
      Reflect.get(scene, "checkStatus").call(scene);
    });
    await expect.poll(() => page.evaluate(() => Reflect.get(window.__qaGame.scene.getScene("GameScene"), "status"))).toBe("gameover");
    await expect.poll(() => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const controls = Reflect.get(scene, "virtualControls") as Phaser.GameObjects.Container | undefined;
      const mock = scene.children.getByName("side-mock-battle-view") as Phaser.GameObjects.Container | null;
      const retry = scene.children.getByName("side-retry-action") as Phaser.GameObjects.Container | null;
      const summonOverlay = Reflect.get(scene, "summonOverlay") as Phaser.GameObjects.Container | undefined;
      const stageBuffOverlay = Reflect.get(scene, "stageBuffOverlay") as Phaser.GameObjects.Container | undefined;
      return {
        legacyControls: controls?.visible ?? false,
        mockVisible: mock?.visible ?? false,
        retryVisible: retry?.visible ?? false,
        retryHeight: retry?.height ?? 0,
        summonOverlayVisible: summonOverlay?.visible ?? false,
        stageBuffOverlayVisible: stageBuffOverlay?.visible ?? false,
      };
    })).toEqual({
      legacyControls: false,
      mockVisible: false,
      retryVisible: true,
      retryHeight: 58,
      summonOverlayVisible: false,
      stageBuffOverlayVisible: false,
    });
    const box = (await page.locator("canvas").boundingBox())!;
    expect(58 * box.height / 450).toBeGreaterThanOrEqual(44);
    await page.locator("canvas").screenshot({
      path: "e2e/screenshots/side-game-over-844x390.png",
      animations: "disabled",
    });
    await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const restartKey = Reflect.get(scene, "restartKey") as Phaser.Input.Keyboard.Key;
      scene.input.enabled = true;
      scene.input.keyboard!.enabled = true;
      restartKey.enabled = true;
      restartKey.reset();
    });
    await touchGamePoint(page, 400, 348);
    await expect.poll(() => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const status = Reflect.get(scene, "status") as string;
      const restartKey = Reflect.get(scene, "restartKey") as Phaser.Input.Keyboard.Key;
      return status === "playing" || restartKey.isDown;
    })).toBe(true);
    await expect.poll(() => page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      return Reflect.get(scene, "status");
    })).toBe("playing");
    // Let the restarted scene finish its first wave setup before Playwright
    // tears down the page; WebKit otherwise races Phaser's text texture draw.
    await page.waitForTimeout(1_000);
  });
});

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("keeps foreground depth but disables foliage sway and slash afterimages", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/?visualqa=battle");
    await page.locator("canvas").waitFor();
    await page.waitForFunction(() => !!window.__qaGame);
    await enterBattleForVisualQa(page);
    const state = await page.evaluate(() => {
      const scene = window.__qaGame.scene.getScene("GameScene");
      const foliage = scene.children.list.filter(child => child.name === "side-foreground-foliage");
      Reflect.get(scene, "spawnAttackFx").call(scene, {
        kind: "melee",
        range: 90,
        damage: 1,
        cooldownMs: 350,
        attackWindowMs: 150,
        projectile: false,
      });
      return {
        reducedMotion: Reflect.get(scene, "reducedMotion") as boolean,
        foliage: foliage.length,
        foliageTweens: foliage.filter(child => scene.tweens.getTweensOf(child).length > 0).length,
        afterimages: scene.children.list.filter(child => child.name === "side-slash-afterimage").length,
      };
    });
    expect(state).toEqual({ reducedMotion: true, foliage: 6, foliageTweens: 0, afterimages: 0 });
  });
});


test("corrupt persisted progress does not block startup", async ({ page }) => {
  await page.evaluate(() => {
    localStorage.setItem("ai_project002_sideScroller_bestWave_v1", "-999");
  });
  await page.reload();
  await expect(page.locator("canvas")).toBeVisible();
  await page.waitForFunction(() => !!window.__qaGame);
});


test("wave tactics explain how the selected stance should fight", async ({ page }) => {
  await page.goto("/?visualqa=battle");
  await page.waitForFunction(() => !!window.__qaGame);
  await enterBattleForVisualQa(page);

  const chainAdvice = await page.evaluate(() => {
    const scene = window.__qaGame.scene.getScene("GameScene");
    Reflect.set(scene, "combatStyle", "chain");
    Reflect.get(scene, "refreshTacticalAdvice").call(scene);
    return (scene.children.getByName("wave-tactic") as Phaser.GameObjects.Text | null)?.text ?? "";
  });
  const drawAdvice = await page.evaluate(() => {
    const scene = window.__qaGame.scene.getScene("GameScene");
    Reflect.set(scene, "combatStyle", "draw");
    Reflect.get(scene, "refreshTacticalAdvice").call(scene);
    return (scene.children.getByName("wave-tactic") as Phaser.GameObjects.Text | null)?.text ?? "";
  });

  expect(chainAdvice.length).toBeGreaterThan(10);
  expect(drawAdvice.length).toBeGreaterThan(10);
  expect(chainAdvice).not.toBe(drawAdvice);
  await page.screenshot({ path: "e2e/screenshots/phone-wave-tactic.png", animations: "disabled" });
});

test("battle HUD reports the live wave without a false level or wave cap", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?visualqa=battle");
  await page.waitForFunction(() => !!window.__qaGame);
  await enterBattleForVisualQa(page);
  const labels = await page.evaluate(() => {
    const scene = window.__qaGame.scene.getScene("GameScene");
    const root = scene.children.getByName("side-mock-battle-view") as Phaser.GameObjects.Container;
    return root.list.filter(node => node.type === "Text").map(node => (node as Phaser.GameObjects.Text).text);
  });
  expect(labels.some(label => /^HP \d+\/\d+$/.test(label))).toBe(true);
  expect(labels.some(label => /^第\d+波$/.test(label))).toBe(true);
  expect(labels.join(" ")).not.toMatch(/LV\.28|WAVE \d+\/3/);
  await page.locator("canvas").screenshot({ path: "e2e/screenshots/side-live-hud-390x844.png", animations: "disabled" });
});


test("rapid re-press keeps the newest battle input held", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?visualqa=battle");
  await page.waitForFunction(() => !!window.__qaGame);
  await enterBattleForVisualQa(page);
  const results = await page.evaluate(async () => {
    const path = "/src/mockBattleView.ts";
    const { BattleInputAdapter } = await import(path);
    const scene = window.__qaGame.scene.getScene("GameScene");
    const adapter = new BattleInputAdapter(scene);
    const original = window.requestAnimationFrame;
    const queue: FrameRequestCallback[] = [];
    window.requestAnimationFrame = callback => { queue.push(callback); return queue.length; };
    const flush = () => { queue.splice(0).forEach(callback => callback(performance.now())); };
    try {
      return ["guard", "attack", "skill", "left", "right", "up", "down"].map(binding => {
        const action = ["guard", "attack", "skill"].includes(binding);
        const key = action ? Reflect.get(scene, `${binding}Key`) : Reflect.get(scene, "cursors")[binding];
        key.reset();
        const press = () => action ? adapter.pressAction(binding) : adapter.press(binding);
        const release = () => action ? adapter.releaseAction(binding) : adapter.release(binding);
        press(); release(); press(); flush();
        const held = key.isDown;
        release(); flush();
        return { binding, held, released: !key.isDown };
      });
    } finally { window.requestAnimationFrame = original; }
  });
  expect(results).toEqual(["guard", "attack", "skill", "left", "right", "up", "down"].map(binding => ({ binding, held: true, released: true })));
});

test("action buttons retain the owning finger until it leaves", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?visualqa=battle");
  await page.waitForFunction(() => !!window.__qaGame);
  await enterBattleForVisualQa(page);
  const results = await page.evaluate(async () => {
    const scene = window.__qaGame.scene.getScene("GameScene");
    const find = (nodes: Phaser.GameObjects.GameObject[], name: string): Phaser.GameObjects.Container | undefined => {
      for (const node of nodes) {
        if (node.name === name) return node as Phaser.GameObjects.Container;
        if (node.type === "Container") {
          const result = find((node as Phaser.GameObjects.Container).list, name);
          if (result) return result;
        }
      }
    };
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const results = [];
    for (const binding of ["guard", "attack", "skill", "up"]) {
      const root = find(scene.children.list, `side-action-${binding}`)!;
      const face = root.list.find(node => !!node.input)!;
      const key = binding === "up" ? Reflect.get(scene, "cursors").up : Reflect.get(scene, `${binding}Key`);
      key.reset();
      const owner = { id: 41 };
      const other = { id: 42 };
      face.emit("pointerdown", owner);
      face.emit("pointerdown", other);
      face.emit("pointerout", other);
      face.emit("pointerup", other);
      await frame();
      const held = key.isDown;
      const pressedScale = root.scaleX;
      face.emit("pointerup", owner);
      await frame();
      const released = !key.isDown;
      const scale = root.scaleX;
      face.emit("pointerdown", owner);
      window.dispatchEvent(new Event("blur"));
      await frame();
      const blurReleased = !key.isDown;
      face.emit("pointerdown", other);
      const reclaimed = key.isDown;
      face.emit("pointerout", other);
      await frame();
      results.push({ binding, held, pressedScale, released, scale, blurReleased, reclaimed, outReleased: !key.isDown });
    }
    return results;
  });
  expect(results).toEqual(["guard", "attack", "skill", "up"].map(binding => ({ binding, held: true, pressedScale: 0.93, released: true, scale: 1, blurReleased: true, reclaimed: true, outReleased: true })));
});
