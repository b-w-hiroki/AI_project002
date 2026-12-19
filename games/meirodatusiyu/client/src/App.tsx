import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";

/* ================= 迷路ロジック ================= */

type Dir = "up" | "down" | "left" | "right";
type Phase = "title" | "playing" | "result";
type Rank = "S" | "A" | "B" | "C";

// 壁の並び: [北, 東, 南, 西]
interface Cell { walls: [boolean, boolean, boolean, boolean] }
interface Maze { size: number; cells: Cell[][]; stars: string[] }
interface Pos { x: number; y: number }

const DELTA: Record<Dir, Pos> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};
const WALL_IDX: Record<Dir, number> = { up: 0, right: 1, down: 2, left: 3 };
const OPPOSITE: Record<Dir, Dir> = { up: "down", down: "up", left: "right", right: "left" };
const GAME_SECONDS = 60;

const keyOf = (x: number, y: number) => `${x},${y}`;

/* 触感: 対応端末だけ短く震える。非対応・拒否は無視 */
const buzz = (pattern: number | number[]) => {
  try { navigator.vibrate?.(pattern); } catch { /* ignore */ }
};
const startOf = (size: number): Pos => ({ x: 0, y: size - 1 });
const goalOf = (size: number): Pos => ({ x: size - 1, y: 0 });

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = a[i] as T;
    a[i] = a[j] as T;
    a[j] = tmp;
  }
  return a;
}

const isWindLevel = (level: number) => level % 3 === 0;

function generateMaze(level: number): Maze {
  const size = Math.max(5, Math.min(5 + level, 13) - (isWindLevel(level) ? 1 : 0));
  const cells: Cell[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => ({ walls: [true, true, true, true] as [boolean, boolean, boolean, boolean] })),
  );
  const visited = new Set<string>([keyOf(0, 0)]);
  const stack: Pos[] = [{ x: 0, y: 0 }];
  while (stack.length > 0) {
    const cur = stack[stack.length - 1] as Pos;
    const options: { dir: Dir; nx: number; ny: number }[] = [];
    (Object.keys(DELTA) as Dir[]).forEach((dir) => {
      const nx = cur.x + DELTA[dir].x;
      const ny = cur.y + DELTA[dir].y;
      if (nx >= 0 && ny >= 0 && nx < size && ny < size && !visited.has(keyOf(nx, ny))) {
        options.push({ dir, nx, ny });
      }
    });
    if (options.length === 0) {
      stack.pop();
      continue;
    }
    const pick = options[Math.floor(Math.random() * options.length)] as { dir: Dir; nx: number; ny: number };
    const curCell = cells[cur.y]?.[cur.x];
    const nextCell = cells[pick.ny]?.[pick.nx];
    if (curCell) curCell.walls[WALL_IDX[pick.dir]] = false;
    if (nextCell) nextCell.walls[WALL_IDX[OPPOSITE[pick.dir]]] = false;
    visited.add(keyOf(pick.nx, pick.ny));
    stack.push({ x: pick.nx, y: pick.ny });
  }

  // 星は行き止まり（壁3面）に置く。足りなければ遠いマスで補う
  const start = startOf(size);
  const goal = goalOf(size);
  const deadEnds: string[] = [];
  const others: string[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if ((x === start.x && y === start.y) || (x === goal.x && y === goal.y)) continue;
      const cell = cells[y]?.[x];
      const wallCount = cell ? cell.walls.filter(Boolean).length : 0;
      if (wallCount === 3) deadEnds.push(keyOf(x, y));
      else if (Math.abs(x - start.x) + Math.abs(y - start.y) >= size) others.push(keyOf(x, y));
    }
  }
  const starCount = isWindLevel(level) ? 5 : level === 1 ? 2 : 3;
  const stars = [...shuffle(deadEnds), ...shuffle(others)].slice(0, starCount);
  return { size, cells, stars };
}

function canMove(maze: Maze, pos: Pos, dir: Dir): boolean {
  const cell = maze.cells[pos.y]?.[pos.x];
  if (!cell) return false;
  return !cell.walls[WALL_IDX[dir]];
}

/** 方向へ滑る経路。壁・分岐点・ゴールで止まる */
function slidePath(maze: Maze, pos: Pos, dir: Dir): Pos[] {
  const goal = goalOf(maze.size);
  const perp: Dir[] = dir === "up" || dir === "down" ? ["left", "right"] : ["up", "down"];
  const steps: Pos[] = [];
  let cur = { ...pos };
  while (canMove(maze, cur, dir)) {
    cur = { x: cur.x + DELTA[dir].x, y: cur.y + DELTA[dir].y };
    steps.push({ ...cur });
    if (cur.x === goal.x && cur.y === goal.y) break;
    if (!canMove(maze, cur, dir)) break;
    if (perp.some((d) => canMove(maze, cur, d))) break;
  }
  return steps;
}

function rankOf(clears: number, stars: number, bonus = 0): Rank {
  const points = clears * 10 + stars * 3 + Math.floor(bonus / 150);
  if (points >= 72) return "S";
  if (points >= 44) return "A";
  if (points >= 24) return "B";
  return "C";
}
const scoreOf = (clears: number, stars: number, bonus = 0) => clears * 1000 + stars * 250 + bonus;

/* ================= 音（WebAudio生成） ================= */

function useSound(enabledRef: { current: boolean }) {
  const ctxRef = useRef<AudioContext | null>(null);
  const ensure = useCallback(() => {
    if (!ctxRef.current) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AC) ctxRef.current = new AC();
    }
    if (ctxRef.current?.state === "suspended") void ctxRef.current.resume();
    return ctxRef.current;
  }, []);

  const tone = useCallback(
    (freq: number, dur: number, type: OscillatorType, vol: number, delay = 0, slideTo?: number) => {
      if (!enabledRef.current) return;
      const ctx = ensure();
      if (!ctx) return;
      const t0 = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
      gain.gain.setValueAtTime(vol, t0);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    },
    [enabledRef, ensure],
  );

  return useMemo(
    () => ({
      unlock: ensure,
      step: () => tone(520, 0.05, "sine", 0.05),
      /* 足あとを踏む音は連続するほど高くなる（山が近づくのが耳で分かる） */
      foot: (chain: number) => tone(560 + Math.min(chain, 9) * 55, 0.08, "sine", 0.08),
      bump: () => tone(140, 0.12, "triangle", 0.12, 0, 90),
      star: () => {
        tone(988, 0.12, "sine", 0.14);
        tone(1319, 0.18, "sine", 0.14, 0.08);
        tone(1760, 0.24, "sine", 0.1, 0.16);
      },
      goal: () => {
        [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.22, "triangle", 0.16, i * 0.09));
      },
      beep: () => tone(880, 0.09, "square", 0.06),
      finish: () => {
        [784, 659, 523].forEach((f, i) => tone(f, 0.26, "triangle", 0.15, i * 0.14));
      },
      fanfare: () => {
        [523, 659, 784, 1047, 784, 1047].forEach((f, i) => tone(f, 0.28, "triangle", 0.16, i * 0.12));
      },
    }),
    [tone, ensure],
  );
}

/* ================= 小物コンポーネント ================= */

/* 紙色＋墨＋鳥青、黄は差し色だけ。面の明度差は不透明度で作る */
const INK = "#26313B";
const LEAF = "#3E7CB1";
const MINT = "#B9D2E4";
const CREAM = "#F6EFE0";
const YELLOW = "#FFC93C";
const ORANGE = "#E8A13A";

function StarIcon({ size = 18, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path d="M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.4l-5.8 3.1 1.1-6.5L2.6 9.4l6.5-.9z" fill={YELLOW} stroke={INK} strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  );
}

/* 決定的な疑似乱数（描画のたびに揺れない配置用） */
const hash01 = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

/* 主人公の鳥。基準の1枚から部品組み替え:
   黄色い丸い体 / 短いくちばし / 頭に1枚の羽 / 太い輪郭線。
   表情は目・眉・くちばしの部品だけを差し替える */
type Expression = "normal" | "focus" | "joy" | "surprise" | "frustration";

function BirdFace({ expression, pupilX, pupilY }: { expression: Expression; pupilX: number; pupilY: number }) {
  if (expression === "joy") {
    return (
      <>
        <path d="M54 50 Q64 39 74 50" fill="none" stroke={INK} strokeWidth="5.5" strokeLinecap="round" />
        <path d="M73 54 L93 60 L74 69 Q69 61 73 54 Z" fill={ORANGE} stroke={INK} strokeWidth="3.6" strokeLinejoin="round" />
      </>
    );
  }
  if (expression === "surprise") {
    return (
      <>
        <path d="M54 31 Q64 25 74 31" fill="none" stroke={INK} strokeWidth="4.2" strokeLinecap="round" />
        <circle cx="64" cy="45" r="11.5" fill={CREAM} stroke={INK} strokeWidth="3.6" />
        <circle cx={64 + pupilX * 0.5} cy={45 + pupilY * 0.5} r="3.2" fill={INK} />
        <ellipse cx="83" cy="63" rx="6.5" ry="8.5" fill={ORANGE} stroke={INK} strokeWidth="3.4" />
      </>
    );
  }
  if (expression === "frustration") {
    return (
      <>
        <path d="M53 36 L75 44" stroke={INK} strokeWidth="4.6" strokeLinecap="round" />
        <path d="M56 47 L68 53 L56 59" fill="none" stroke={INK} strokeWidth="4.6" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M73 62 L92 66 L74 72 Q70 67 73 62 Z" fill={ORANGE} stroke={INK} strokeWidth="3.6" strokeLinejoin="round" />
      </>
    );
  }
  return (
    <>
      {expression === "focus" && (
        <path d="M53 35 L75 42" stroke={INK} strokeWidth="4.6" strokeLinecap="round" />
      )}
      <g className="eye">
        <circle cx="64" cy="46" r="9.5" fill={CREAM} stroke={INK} strokeWidth="3.4" />
        <circle cx={64 + pupilX} cy={46 + pupilY} r="4.8" fill={INK} />
        <circle cx={65.8 + pupilX} cy={44.2 + pupilY} r="1.7" fill={CREAM} />
      </g>
      <path d="M74 52 L93 59 L74 67 Q70 59 74 52 Z" fill={ORANGE} stroke={INK} strokeWidth="3.6" strokeLinejoin="round" />
    </>
  );
}

function Bird({ facing, bumpKey, state, expression = "normal", landKey = 0 }: {
  facing: Dir; bumpKey: number; state: "idle" | "run" | "celebrate";
  expression?: Expression; landKey?: number;
}) {
  const flip = facing === "left" ? -1 : 1;
  const tilt = facing === "up" ? -10 : facing === "down" ? 10 : 5;
  const pupilX = facing === "left" || facing === "right" ? 2.6 : 0;
  const pupilY = facing === "up" ? -2.4 : facing === "down" ? 2.4 : 0;
  return (
    <div key={bumpKey} className={`relative h-full w-full ${bumpKey > 0 ? "bump-shake" : ""}`}>
      <div key={landKey} className={`h-full w-full ${landKey > 0 ? "land-squash" : ""}`}>
        <div className={`bird-motion bird-${state} h-full w-full`}>
          <svg viewBox="0 0 100 100" className="bird-svg h-full w-full" aria-hidden="true"
            style={{ transform: `scaleX(${flip}) rotate(${tilt}deg)`, transition: "transform 140ms ease" }}>
            <ellipse className="bird-shadow" cx="50" cy="96" rx="25" ry="4.2" fill={INK} opacity="0.2" />
            {/* 尾羽 */}
            <path className="tail" d="M18 58 L3 47 L10 63 L1 70 L16 76 Z" fill={ORANGE} stroke={INK} strokeWidth="3.6" strokeLinejoin="round" />
            {/* 足 */}
            <g className="leg-a">
              <line x1="42" y1="84" x2="42" y2="93" stroke={ORANGE} strokeWidth="4.6" strokeLinecap="round" />
              <ellipse cx="46" cy="95" rx="7.5" ry="3.2" fill={ORANGE} stroke={INK} strokeWidth="2.6" />
            </g>
            <g className="leg-b">
              <line x1="59" y1="84" x2="59" y2="93" stroke={ORANGE} strokeWidth="4.6" strokeLinecap="round" />
              <ellipse cx="63" cy="95" rx="7.5" ry="3.2" fill={ORANGE} stroke={INK} strokeWidth="2.6" />
            </g>
            {/* 体: 黄色い丸 */}
            <ellipse cx="49" cy="57" rx="36" ry="34" fill={LEAF} stroke={INK} strokeWidth="4.6" />
            <ellipse cx="57" cy="70" rx="19" ry="16" fill={CREAM} />
            {/* 翼 */}
            <path className="wing" d="M38 52 Q22 58 27 74 Q41 76 46 62 Q45 50 38 52 Z" fill={YELLOW} stroke={INK} strokeWidth="3.6" strokeLinejoin="round" />
            {/* 頭の羽は1枚 */}
            <path d="M47 26 Q42 5 27 1 Q50 -3 57 19 Q53 28 47 26 Z" fill={LEAF} stroke={INK} strokeWidth="3.6" strokeLinejoin="round" />
            <circle cx="53" cy="62" r="6" fill={ORANGE} opacity="0.55" />
            <BirdFace expression={expression} pupilX={pupilX} pupilY={pupilY} />
          </svg>
        </div>
      </div>
    </div>
  );
}

/* 星取得のきらめき（前景エフェクト） */
function SparkleBurst({ id, x, y, size }: { id: number; x: number; y: number; size: number }) {
  const pieces = useMemo(
    () =>
      Array.from({ length: 10 }, (_, i) => {
        const angle = (i / 10) * Math.PI * 2 + hash01(id + i) * 0.5;
        const dist = 26 + hash01(id * 3 + i) * 22;
        return {
          id: i,
          dx: Math.cos(angle) * dist,
          dy: Math.sin(angle) * dist - 8,
          color: CONFETTI_COLORS[i % CONFETTI_COLORS.length] as string,
          delay: hash01(i + id) * 0.08,
        };
      }),
    [id],
  );
  return (
    <div key={id} className="pointer-events-none absolute z-20" aria-hidden="true"
      style={{ left: `${((x + 1) / (size + 1)) * 100}%`, top: `${((y + 1.18) / (size + 1)) * 100}%` }}>
      {pieces.map((p) => (
        <span key={p.id} className="sparkle-piece absolute"
          style={{
            "--dx": `${p.dx}px`,
            "--dy": `${p.dy}px`,
            backgroundColor: p.color,
            animationDelay: `${p.delay}s`,
          } as React.CSSProperties} />
      ))}
    </div>
  );
}

/* ================= ステージのレイヤー =================
   座標系: 迷路は 0..size。周囲に遠景が見える余白を持たせる
   （左・右・下 0.5/0.5/0.32 マス、上 0.68 マスぶんの空） */
const stageViewBox = (size: number) => `-0.5 -0.68 ${size + 1} ${size + 1}`;

function TreeShape({ color }: { color: string }) {
  return (
    <>
      <rect x={-0.035} y={-0.17} width={0.07} height={0.17} fill={INK} />
      <circle cx={0} cy={-0.36} r={0.21} fill={color} />
      <circle cx={-0.15} cy={-0.25} r={0.145} fill={color} />
      <circle cx={0.15} cy={-0.25} r={0.145} fill={color} />
    </>
  );
}

/* レイヤー1 遠景: 空・太陽・雲・丘・木々・柵・足元の小物（いちばん遅く動く） */
function FarLayer({ size }: { size: number }) {
  const treeCount = Math.max(6, Math.round(size * 1.1));
  const clouds = [
    { x: size * 0.14, y: -0.5, s: 1, delay: 0 },
    { x: size * 0.52, y: -0.58, s: 0.7, delay: 1.4 },
    { x: size * 0.8, y: -0.3, s: 0.55, delay: 2.6 },
  ];
  const sideTrees = [
    { x: -0.36, y: size * 0.3, delay: 0.3 },
    { x: -0.4, y: size * 0.72, delay: 1.1 },
    { x: size + 0.36, y: size * 0.46, delay: 0.7 },
    { x: size + 0.4, y: size * 0.84, delay: 1.6 },
  ];
  const flowerColors = [YELLOW, ORANGE, CREAM, ORANGE];
  return (
    <svg viewBox={stageViewBox(size)} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
      <rect x={-0.5} y={-0.68} width={size + 1} height={size + 1} fill={CREAM} />
      <rect x={-0.5} y={-0.68} width={size + 1} height={size + 1} fill={MINT} opacity={0.42} />
      {/* 太陽: 面と太い輪郭だけ */}
      <g stroke={ORANGE} strokeWidth={0.045} strokeLinecap="round">
        {Array.from({ length: 8 }, (_, i) => {
          const a = (i / 8) * Math.PI * 2;
          return (
            <line key={i}
              x1={size - 0.04 + Math.cos(a) * 0.27} y1={-0.44 + Math.sin(a) * 0.27}
              x2={size - 0.04 + Math.cos(a) * 0.35} y2={-0.44 + Math.sin(a) * 0.35} />
          );
        })}
      </g>
      <circle cx={size - 0.04} cy={-0.44} r={0.21} fill={YELLOW} stroke={INK} strokeWidth={0.035} />
      {/* 流れる雲 */}
      {clouds.map((c, i) => (
        <g key={i} transform={`translate(${c.x} ${c.y}) scale(${c.s})`}>
          <g className="cloud-drift" style={{ animationDelay: `${c.delay}s` }} fill={CREAM}>
            <ellipse cx={0} cy={0} rx={0.34} ry={0.13} />
            <ellipse cx={-0.2} cy={0.04} rx={0.22} ry={0.1} />
            <ellipse cx={0.22} cy={0.04} rx={0.24} ry={0.1} />
          </g>
        </g>
      ))}
      {/* 遠くを飛ぶ鳥 */}
      {[{ x: size * 0.3, y: -0.52, s: 0.85, delay: 0 }, { x: size * 0.43, y: -0.41, s: 0.55, delay: 1.8 }].map((b, i) => (
        <g key={i} transform={`translate(${b.x} ${b.y}) scale(${b.s})`}>
          <path className="sky-bird" style={{ animationDelay: `${b.delay}s` }}
            d="M-0.13 0 Q-0.06 -0.08 0 0 Q0.06 -0.08 0.13 0"
            fill="none" stroke={INK} strokeWidth={0.045} strokeLinecap="round" opacity={0.6} />
        </g>
      ))}
      {/* 丘は2面の明度差 */}
      <path d={`M-0.5 0.02 Q ${size * 0.25} -0.38 ${size * 0.55} -0.14 T ${size + 0.5} -0.24 L ${size + 0.5} 0.02 Z`}
        fill={MINT} opacity={0.55} />
      <path d={`M-0.5 0.06 Q ${size * 0.35} -0.2 ${size * 0.7} -0.02 T ${size + 0.5} 0.0 L ${size + 0.5} 0.06 Z`}
        fill={LEAF} opacity={0.75} />
      {/* 奥の木々（明るい面） */}
      {Array.from({ length: treeCount }, (_, i) => {
        const x = -0.35 + (i + 0.5) * ((size + 0.7) / treeCount);
        const sc = 0.7 + hash01(i * 3 + 1) * 0.35;
        return (
          <g key={`back-${i}`} transform={`translate(${x} 0.01) scale(${sc})`} opacity={0.65}>
            <TreeShape color={MINT} />
          </g>
        );
      })}
      {/* 手前の木々（濃い面、そよぐ） */}
      {Array.from({ length: treeCount }, (_, i) => {
        const x = -0.4 + i * ((size + 0.8) / Math.max(1, treeCount - 1));
        const sc = 0.95 + hash01(i * 5 + 2) * 0.38;
        return (
          <g key={`front-${i}`} transform={`translate(${x} 0.07) scale(${sc})`}>
            <g className="tree-sway" style={{ animationDelay: `${(i % 5) * 0.45}s` }}>
              <TreeShape color={INK} />
            </g>
          </g>
        );
      })}
      {/* 左右から覗く木（額縁） */}
      {sideTrees.map((t, i) => (
        <g key={`side-${i}`} transform={`translate(${t.x} ${t.y}) scale(1.6)`}>
          <g className="tree-sway" style={{ animationDelay: `${t.delay}s` }}>
            <TreeShape color={INK} />
          </g>
        </g>
      ))}
      {/* 足元の草原 */}
      <path d={`M-0.5 ${size + 0.08} Q ${size * 0.3} ${size - 0.06} ${size * 0.55} ${size + 0.06} T ${size + 0.5} ${size + 0.02} L ${size + 0.5} ${size + 0.34} L -0.5 ${size + 0.34} Z`}
        fill={INK} />
      {Array.from({ length: 14 }, (_, i) => (
        <circle key={`flower-${i}`}
          cx={-0.35 + hash01(i * 7 + 3) * (size + 0.7)}
          cy={size + 0.15 + hash01(i * 11 + 4) * 0.14}
          r={0.04} fill={flowerColors[i % flowerColors.length]} />
      ))}
      {Array.from({ length: 12 }, (_, i) => (
        <g key={`grass-${i}`} transform={`translate(${-0.3 + hash01(i * 13 + 5) * (size + 0.6)} ${size + 0.31})`}>
          <path className="grass-blade" style={{ animationDelay: `${(i % 6) * 0.3}s` }}
            d="M0 0 Q0.03 -0.12 0.08 -0.17" fill="none" stroke={MINT} strokeWidth={0.035} strokeLinecap="round" />
        </g>
      ))}
      {/* 小物: きのこ（左下）と石ころ（右下） */}
      <g transform={`translate(-0.32 ${size + 0.24})`}>
        <rect x={-0.045} y={-0.09} width={0.09} height={0.1} rx={0.03} fill={CREAM} />
        <path d="M-0.13 -0.08 Q0 -0.26 0.13 -0.08 Z" fill={ORANGE} stroke={INK} strokeWidth={0.028} strokeLinejoin="round" />
        <circle cx={-0.05} cy={-0.14} r={0.025} fill={CREAM} />
        <circle cx={0.05} cy={-0.11} r={0.02} fill={CREAM} />
      </g>
      <g fill={MINT}>
        <ellipse cx={size + 0.3} cy={size + 0.26} rx={0.11} ry={0.06} />
        <ellipse cx={size + 0.42} cy={size + 0.29} rx={0.08} ry={0.045} />
      </g>
    </svg>
  );
}

/* レイヤー3 近景・地面: 通路の床、小石、通った道、ゴール台、スタート印 */
function FloorLayer({ size, visited, starMarks, goal }: { size: number; visited: Set<string>; starMarks: Set<string>; goal: Pos }) {
  const pebbles = useMemo(
    () =>
      Array.from({ length: size * 7 }, (_, i) => ({
        x: 0.12 + hash01(i * 3 + size) * (size - 0.24),
        y: 0.12 + hash01(i * 7 + size * 2) * (size - 0.24),
        r: 0.022 + hash01(i * 11) * 0.03,
        mint: hash01(i * 13) > 0.72,
      })),
    [size],
  );
  return (
    <svg viewBox={stageViewBox(size)} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
      <defs>
        <clipPath id="floor-clip">
          <rect x={0} y={0} width={size} height={size} rx={0.12} />
        </clipPath>
      </defs>
      {/* 盤面の落影は硬い影1枚 */}
      <rect x={0.06} y={0.11} width={size} height={size} rx={0.12} fill={INK} opacity={0.28} />
      <rect x={0} y={0} width={size} height={size} rx={0.12} fill={CREAM} />
      <g clipPath="url(#floor-clip)">
        {pebbles.map((pb, i) => (
          <ellipse key={i} cx={pb.x} cy={pb.y} rx={pb.r * 1.5} ry={pb.r} fill={pb.mint ? MINT : YELLOW} opacity={pb.mint ? 0.85 : 0.32} />
        ))}
        {/* 通った道 */}
        {[...visited].map((k) => {
          const [x = 0, y = 0] = k.split(",").map(Number);
          return (
            <g key={k} className="visited-cell">
              <rect x={x + 0.04} y={y + 0.04} width={0.92} height={0.92} rx={0.14} fill={MINT} />
              {/* 足あと: 踏み直すと消える、一度だけの資源 */}
              <ellipse cx={x + 0.38} cy={y + 0.42} rx={0.09} ry={0.13} fill={INK} opacity={0.32} transform={`rotate(-18 ${x + 0.38} ${y + 0.42})`} />
              <ellipse cx={x + 0.62} cy={y + 0.62} rx={0.09} ry={0.13} fill={INK} opacity={0.32} transform={`rotate(-18 ${x + 0.62} ${y + 0.62})`} />
            </g>
          );
        })}
        {/* 星あと: 集めた星は盤面に残る。踏み直すと足あとと同じく連鎖が伸びる */}
        {[...starMarks].map((k) => {
          const [x = 0, y = 0] = k.split(",").map(Number);
          return (
            <g key={`mark-${k}`} className="visited-cell">
              <circle cx={x + 0.5} cy={y + 0.5} r={0.34} fill={YELLOW} opacity={0.35} />
              <path d={`M ${x + 0.5} ${y + 0.26} L ${x + 0.58} ${y + 0.42} L ${x + 0.74} ${y + 0.45} L ${x + 0.62} ${y + 0.56} L ${x + 0.65} ${y + 0.72} L ${x + 0.5} ${y + 0.63} L ${x + 0.35} ${y + 0.72} L ${x + 0.38} ${y + 0.56} L ${x + 0.26} ${y + 0.45} L ${x + 0.42} ${y + 0.42} Z`}
                fill={YELLOW} stroke={ORANGE} strokeWidth={0.035} strokeLinejoin="round" opacity={0.95} />
            </g>
          );
        })}
        {/* ゴール台 */}
        <rect x={goal.x + 0.04} y={goal.y + 0.04} width={0.92} height={0.92} rx={0.14} fill={ORANGE} opacity={0.3} />
        <circle className="goal-ring" cx={goal.x + 0.5} cy={goal.y + 0.5} r={0.35}
          fill="none" stroke={ORANGE} strokeWidth={0.055} />
      </g>
      {/* 盤面の輪郭は太く1本 */}
      <rect x={0} y={0} width={size} height={size} rx={0.12} fill="none" stroke={INK} strokeWidth={0.06} />
      {/* スタート印 */}
      <circle cx={0.5} cy={size - 0.5} r={0.18} fill="none" stroke={LEAF} strokeWidth={0.055} opacity={0.55} />
      <circle cx={0.5} cy={size - 0.5} r={0.07} fill={LEAF} opacity={0.55} />
    </svg>
  );
}

interface WallLine { x1: number; y1: number; x2: number; y2: number }

/* レイヤー2 中景: 生け垣。太い輪郭→葉の面→光の面→葉むらと実。
   角には丸い葉玉を置いて継ぎ目を消す */
function HedgeLayer({ size, wallLines }: { size: number; wallLines: WallLine[] }) {
  const tufts = useMemo(
    () =>
      wallLines.flatMap((l, i) => {
        const pts: { x: number; y: number; r: number; delay: number; berry: boolean; color: string }[] = [];
        [0.22, 0.55, 0.85].forEach((t, j) => {
          const h = hash01(i * 3 + j);
          if (h < 0.4) return;
          pts.push({
            x: l.x1 + (l.x2 - l.x1) * t + (hash01(i + j * 7) - 0.5) * 0.1,
            y: l.y1 + (l.y2 - l.y1) * t + (hash01(i * 2 + j * 9) - 0.5) * 0.1,
            r: 0.052 + hash01(i * 5 + j) * 0.045,
            delay: (i % 8) * 0.17 + j * 0.11,
            berry: hash01(i * 11 + j) > 0.92,
            color: h > 0.74 ? MINT : LEAF,
          });
        });
        return pts;
      }),
    [wallLines],
  );
  const joints = useMemo(() => {
    const seen = new Set<string>();
    const pts: Pos[] = [];
    wallLines.forEach((l) => {
      [{ x: l.x1, y: l.y1 }, { x: l.x2, y: l.y2 }].forEach((pt) => {
        const k = `${pt.x},${pt.y}`;
        if (!seen.has(k)) { seen.add(k); pts.push(pt); }
      });
    });
    return pts;
  }, [wallLines]);
  const lines = (stroke: string, width: number, opacity = 1) =>
    wallLines.map((l, i) => (
      <line key={i} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2}
        stroke={stroke} strokeWidth={width} strokeLinecap="round" opacity={opacity} />
    ));
  return (
    <svg viewBox={stageViewBox(size)} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
      {/* 硬い落影 */}
      <g transform="translate(0.055 0.075)">{lines(INK, 0.3, 0.22)}</g>
      {/* 太い輪郭 */}
      {lines(INK, 0.305)}
      {/* 葉の面 */}
      {lines(LEAF, 0.24)}
      {/* 角の葉玉 */}
      {joints.map((pt, i) => (
        <circle key={`j-${i}`} cx={pt.x} cy={pt.y} r={0.135} fill={LEAF} />
      ))}
      {/* 光を受ける上面 */}
      <g transform="translate(-0.045 -0.055)">{lines(MINT, 0.1, 0.9)}</g>
      {joints.map((pt, i) => (
        <circle key={`jh-${i}`} cx={pt.x - 0.045} cy={pt.y - 0.055} r={0.055} fill={MINT} opacity={0.9} />
      ))}
      {/* そよぐ葉むらと実 */}
      {tufts.map((t, i) =>
        t.berry ? (
          <circle key={i} className="leaf" cx={t.x} cy={t.y} r={0.045} fill={ORANGE} stroke={INK} strokeWidth={0.022}
            style={{ animationDelay: `${t.delay}s` }} />
        ) : (
          <circle key={i} className="leaf" cx={t.x} cy={t.y} r={t.r} fill={t.color}
            style={{ animationDelay: `${t.delay}s` }} />
        ),
      )}
    </svg>
  );
}

const sparklePath = (cx: number, cy: number, r: number) =>
  `M ${cx} ${cy - r} L ${cx + r * 0.28} ${cy - r * 0.28} L ${cx + r} ${cy} L ${cx + r * 0.28} ${cy + r * 0.28} L ${cx} ${cy + r} L ${cx - r * 0.28} ${cy + r * 0.28} L ${cx - r} ${cy} L ${cx - r * 0.28} ${cy - r * 0.28} Z`;

/* レイヤー3 近景・アイテム: 浮遊して回る星、はためく旗、スタートの立て札 */
function ItemsLayer({ size, stars, goal }: { size: number; stars: string[]; goal: Pos }) {
  return (
    <svg viewBox={stageViewBox(size)} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
      {stars.map((k) => {
        const [x = 0, y = 0] = k.split(",").map(Number);
        const delay = `${hash01(x * 10 + y) * 0.9}s`;
        return (
          <g key={k}>
            <circle className="star-glow" cx={x + 0.5} cy={y + 0.5} r={0.37} fill={YELLOW} style={{ animationDelay: delay }} />
            <path className="star-twinkle" style={{ animationDelay: delay }}
              d={`M ${x + 0.5} ${y + 0.15} L ${x + 0.62} ${y + 0.4} L ${x + 0.87} ${y + 0.43} L ${x + 0.68} ${y + 0.61} L ${x + 0.73} ${y + 0.86} L ${x + 0.5} ${y + 0.72} L ${x + 0.27} ${y + 0.86} L ${x + 0.32} ${y + 0.61} L ${x + 0.13} ${y + 0.43} L ${x + 0.38} ${y + 0.4} Z`}
              fill={YELLOW} stroke={INK} strokeWidth={0.05} strokeLinejoin="round" />
            <circle cx={x + 0.44} cy={y + 0.42} r={0.045} fill={CREAM} />
          </g>
        );
      })}
      {/* ゴールの旗 */}
      <g className="goal-wave">
        <line x1={goal.x + 0.36} y1={goal.y + 0.88} x2={goal.x + 0.36} y2={goal.y + 0.14}
          stroke={INK} strokeWidth={0.075} strokeLinecap="round" />
        <path d={`M ${goal.x + 0.36} ${goal.y + 0.14} Q ${goal.x + 0.62} ${goal.y + 0.07} ${goal.x + 0.88} ${goal.y + 0.24} Q ${goal.x + 0.62} ${goal.y + 0.37} ${goal.x + 0.36} ${goal.y + 0.45} Z`}
          fill={ORANGE} stroke={INK} strokeWidth={0.038} strokeLinejoin="round" />
        <circle cx={goal.x + 0.36} cy={goal.y + 0.12} r={0.055} fill={YELLOW} stroke={INK} strokeWidth={0.03} />
      </g>
      <ellipse cx={goal.x + 0.36} cy={goal.y + 0.9} rx={0.13} ry={0.055} fill={INK} stroke={INK} strokeWidth={0.03} />
      {/* 旗まわりのきらめき */}
      {[
        { cx: goal.x + 0.84, cy: goal.y + 0.64, r: 0.11, delay: "0s" },
        { cx: goal.x + 0.14, cy: goal.y + 0.3, r: 0.08, delay: "0.4s" },
        { cx: goal.x + 0.68, cy: goal.y + 0.88, r: 0.07, delay: "0.8s" },
      ].map((s, i) => (
        <path key={i} className="sparkle-twinkle" style={{ animationDelay: s.delay }}
          d={sparklePath(s.cx, s.cy, s.r)} fill={YELLOW} stroke={INK} strokeWidth={0.024} strokeLinejoin="round" />
      ))}
      {/* スタートの立て札 */}
      <g transform={`translate(0.14 ${size - 0.12}) rotate(-5)`}>
        <rect x={-0.025} y={-0.3} width={0.05} height={0.3} fill={INK} />
        <rect x={-0.16} y={-0.52} width={0.34} height={0.24} rx={0.045} fill={CREAM} stroke={INK} strokeWidth={0.035} />
        <path d="M-0.08 -0.4 L0.06 -0.4 M0.0 -0.47 L0.08 -0.4 L0.0 -0.33" fill="none" stroke={ORANGE} strokeWidth={0.045} strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </svg>
  );
}

/* レイヤー4 前景: 画面の縁にかかる葉のシルエット（いちばん速く動く視差） */
function ForegroundLayer({ size }: { size: number }) {
  const leaf = (x: number, y: number, rot: number, sc: number, color: string, delay: number, key: string) => (
    <g key={key} transform={`translate(${x} ${y}) rotate(${rot}) scale(${sc})`}>
      <path className="fg-leaf" style={{ animationDelay: `${delay}s` }}
        d="M0 0 Q0.2 -0.3 0.48 -0.38 Q0.42 -0.06 0.14 0.08 Q0.04 0.05 0 0 Z" fill={color} />
    </g>
  );
  return (
    <svg viewBox={stageViewBox(size)} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
      {/* 左下 */}
      {leaf(-0.52, size + 0.34, -18, 1.5, INK, 0, "bl1")}
      {leaf(-0.5, size + 0.3, 22, 1.15, INK, 0.5, "bl2")}
      {leaf(-0.46, size + 0.36, -52, 1.0, INK, 1.0, "bl3")}
      {/* 右下 */}
      {leaf(size + 0.52, size + 0.34, 198, 1.5, INK, 0.3, "br1")}
      {leaf(size + 0.5, size + 0.3, 158, 1.15, INK, 0.8, "br2")}
      {leaf(size + 0.46, size + 0.36, 232, 1.0, INK, 1.3, "br3")}
      {/* 上の縁から垂れる葉（空の余白だけ） */}
      {leaf(-0.52, -0.72, 58, 1.05, INK, 0.2, "tl1")}
      {leaf(-0.34, -0.74, 96, 0.8, LEAF, 0.9, "tl2")}
      {leaf(size + 0.52, -0.72, 122, 1.05, INK, 0.6, "tr1")}
      {leaf(size + 0.34, -0.74, 84, 0.8, LEAF, 1.4, "tr2")}
    </svg>
  );
}

const CONFETTI_COLORS = [YELLOW, ORANGE, ORANGE, MINT, CREAM];
function Confetti({ burstId }: { burstId: number }) {
  const pieces = useMemo(
    () =>
      Array.from({ length: 30 }, (_, i) => ({
        id: i,
        left: Math.random() * 96,
        delay: Math.random() * 0.25,
        color: CONFETTI_COLORS[i % CONFETTI_COLORS.length] as string,
        round: i % 3 === 0,
        w: 6 + Math.random() * 6,
      })),
    [burstId],
  );
  if (burstId === 0) return null;
  return (
    <div key={burstId} className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]" aria-hidden="true">
      {pieces.map((p) => (
        <span key={p.id} className="confetti-piece absolute top-0"
          style={{
            left: `${p.left}%`, width: p.w, height: p.round ? p.w : p.w * 0.45,
            backgroundColor: p.color, borderRadius: p.round ? "50%" : 2,
            animationDelay: `${p.delay}s`,
          }} />
      ))}
    </div>
  );
}

/* ================= 本体 ================= */

export function App() {
  const queryClient = useQueryClient();
  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });

  const [phase, setPhase] = useState<Phase>("title");
  const [maze, setMaze] = useState<Maze>(() => generateMaze(1));
  const [pos, setPos] = useState<Pos>(() => startOf(6));
  const [facing, setFacing] = useState<Dir>("right");
  const [level, setLevel] = useState(1);
  const [clears, setClears] = useState(0);
  const [starsGot, setStarsGot] = useState(0);
  const [bonus, setBonus] = useState(0);
  const [timeLeft, setTimeLeft] = useState(GAME_SECONDS);
  const [visited, setVisited] = useState<Set<string>>(() => new Set([keyOf(0, 5)]));
  const [starMarks, setStarMarks] = useState<Set<string>>(() => new Set());
  const [chain, setChain] = useState(0);
  const [message, setMessage] = useState("スワイプで進もう！");
  const [paused, setPaused] = useState(false);
  const [celebrating, setCelebrating] = useState(false);
  const [isMoving, setIsMoving] = useState(false);
  const [burstId, setBurstId] = useState(0);
  const [bumpKey, setBumpKey] = useState(0);
  const [floatText, setFloatText] = useState<{ id: number; text: string; x: number; y: number } | null>(null);
  const [exprOverride, setExprOverride] = useState<Expression | null>(null);
  const [landKey, setLandKey] = useState(0);
  const [soundOn, setSoundOn] = useState(() => {
    try { return localStorage.getItem("meiro-sound") !== "off"; } catch { return true; }
  });
  const [isNewRecord, setIsNewRecord] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [savedBest, setSavedBest] = useState<{ clears: number; stars: number; score: number; rank: Rank; plays: number } | null>(null);

  const soundRef = useRef(soundOn);
  soundRef.current = soundOn;
  const sound = useSound(soundRef);

  const phaseRef = useRef(phase); phaseRef.current = phase;
  const mazeRef = useRef(maze); mazeRef.current = maze;
  const posRef = useRef(pos); posRef.current = pos;
  const pausedRef = useRef(paused); pausedRef.current = paused;
  const celebratingRef = useRef(celebrating); celebratingRef.current = celebrating;
  const movingRef = useRef(false);
  const pendingRef = useRef<Dir[]>([]);
  const overlayAtRef = useRef(0); // 結果・一時停止が現れた時刻（出現直後の誤タップ防止）
  const tapGuardUntilRef = useRef(0); // 開始・再開直後の二度押しタップを移動にしない
  const stageRef = useRef<HTMLDivElement | null>(null);
  const clearPointersRef = useRef<() => void>(() => {});
  const setPausedBothRef = useRef<(next: boolean) => void>(() => {});
  const clearsRef = useRef(0);
  const starsRef = useRef(0);
  const bonusRef = useRef(0);
  const starsThisLevelRef = useRef(0);
  const visitedRef = useRef<Set<string>>(new Set([keyOf(0, 5)]));
  const starMarksRef = useRef<Set<string>>(new Set());
  const chainRef = useRef(0);
  const levelRef = useRef(1);
  const timeRef = useRef(GAME_SECONDS);
  const finishedRef = useRef(false);
  const lastBeepRef = useRef(99);
  const lastResultRef = useRef<{ clears: number; stars: number; score: number; rank: Rank } | null>(null);
  const timersRef = useRef<number[]>([]);

  const later = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(fn, ms);
    timersRef.current.push(id);
  }, []);

  /* 表情を一瞬だけ差し替える（驚き・喜びの瞬間） */
  const flashExpr = useCallback((expr: Expression, ms: number) => {
    setExprOverride(expr);
    later(() => setExprOverride((prev) => (prev === expr ? null : prev)), ms);
  }, [later]);
  useEffect(() => () => { timersRef.current.forEach((id) => window.clearTimeout(id)); }, []);

  const saveMutation = useMutation({
    mutationFn: (args: { clears: number; stars: number; score: number; rank: Rank }) => api.saveResult(args),
    onSuccess: (data) => {
      setSavedBest(data.best);
      if (phaseRef.current !== "result") { void queryClient.invalidateQueries({ queryKey: ["best"] }); return; }
      setIsNewRecord(data.isNewRecord);
      if (data.isNewRecord && data.best.score > 0) {
        setBurstId((b) => b + 1);
        sound.fanfare();
      }
      void queryClient.invalidateQueries({ queryKey: ["best"] });
    },
    onError: () => setSaveError(true),
  });
  const saveRef = useRef(saveMutation.mutate);
  saveRef.current = saveMutation.mutate;

  const setupLevel = useCallback((lv: number) => {
    const m = generateMaze(lv);
    const start = startOf(m.size);
    mazeRef.current = m;
    posRef.current = start;
    levelRef.current = lv;
    setMaze(m);
    setPos(start);
    setLevel(lv);
    starsThisLevelRef.current = 0;
    visitedRef.current = new Set([keyOf(start.x, start.y)]);
    setVisited(visitedRef.current);
    starMarksRef.current = new Set();
    setStarMarks(starMarksRef.current);
    chainRef.current = 0;
    setChain(0);
    setFacing("right");
  }, []);

  const finishGame = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    movingRef.current = false;
    pausedRef.current = false;
    setPaused(false);
    setIsMoving(false);
    pendingRef.current = [];
    overlayAtRef.current = Date.now();
    clearPointersRef.current();
    setPhase("result");
    phaseRef.current = "result";
    setMessage("タイムアップ！おつかれさま");
    sound.finish();
    const c = clearsRef.current;
    const s = starsRef.current;
    const result = { clears: c, stars: s, score: scoreOf(c, s, bonusRef.current), rank: rankOf(c, s, bonusRef.current) };
    lastResultRef.current = result;
    saveRef.current(result);
  }, [sound]);

  const startGame = useCallback(() => {
    // 結果・一時停止の出現直後は、移動のつもりのタップで開始しない
    if ((phaseRef.current === "result" || pausedRef.current) && Date.now() - overlayAtRef.current < 500) return;
    tapGuardUntilRef.current = Date.now() + 300;
    clearPointersRef.current();
    sound.unlock();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
    finishedRef.current = false;
    movingRef.current = false;
    pendingRef.current = [];
    pausedRef.current = false;
    celebratingRef.current = false;
    clearsRef.current = 0;
    starsRef.current = 0;
    bonusRef.current = 0;
    setBonus(0);
    timeRef.current = GAME_SECONDS;
    lastBeepRef.current = 99;
    setClears(0);
    setStarsGot(0);
    setTimeLeft(GAME_SECONDS);
    setPaused(false);
    setCelebrating(false);
    setIsMoving(false);
    setIsNewRecord(false);
    setSaveError(false);
    setSavedBest(null);
    setFloatText(null);
    setExprOverride(null);
    setLandKey(0);
    setupLevel(1);
    setPhase("playing");
    phaseRef.current = "playing";
    setMessage("旗までダッシュ！");
  }, [setupLevel, sound]);

  const goTitle = useCallback(() => {
    if ((phaseRef.current === "result" || pausedRef.current) && Date.now() - overlayAtRef.current < 500) return;
    tapGuardUntilRef.current = Date.now() + 300;
    clearPointersRef.current();
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
    movingRef.current = false;
    pendingRef.current = [];
    pausedRef.current = false;
    celebratingRef.current = false;
    setPaused(false);
    setCelebrating(false);
    setIsMoving(false);
    setupLevel(1);
    setPhase("title");
    phaseRef.current = "title";
    setMessage("スワイプで進もう！");
  }, [setupLevel]);

  /* ---- 移動 ---- */
  const move = useCallback(
    (dir: Dir) => {
      if (phaseRef.current !== "playing" || pausedRef.current) return;
      if (celebratingRef.current || movingRef.current) {
        // 滑走・クリア演出中の入力は捨てず、順番にためて実行する（高速入力の取りこぼし防止）
        if (pendingRef.current.length < 4) pendingRef.current.push(dir);
        return;
      }
      const m = mazeRef.current;
      const steps = slidePath(m, posRef.current, dir);
      setFacing(dir);
      if (steps.length === 0) {
        setBumpKey((k) => k + 1);
        flashExpr("surprise", 520);
        setMessage("壁だ！別の道へ");
        sound.bump();
        buzz(12);
        const queued = pendingRef.current.shift();
        if (queued) move(queued);
        return;
      }
      movingRef.current = true;
      setIsMoving(true);
      const goal = goalOf(m.size);
      let i = 0;
      const stepOnce = () => {
        if (phaseRef.current !== "playing") { movingRef.current = false; setIsMoving(false); return; }
        if (pausedRef.current) { later(stepOnce, 120); return; }
        const next = steps[i];
        if (!next) return;
        posRef.current = next;
        setPos(next);
        // 足あとと星あと: 通った道・集めた星が盤面に残る。踏み直すと消える（一度だけの資源）。
        // 新しい道に踏み出すと連鎖は切れる。連続で踏み直すほど山が大きく、
        // 3つで+1秒、6つで+2秒、9つで+3秒。自分の道をいつ食うかが判断になる
        const cellKey = keyOf(next.x, next.y);
        const wasFootprint = visitedRef.current.has(cellKey);
        const wasStarMark = starMarksRef.current.has(cellKey);
        const nextVisited = new Set(visitedRef.current);
        let ateTrail = false;
        if (wasFootprint || wasStarMark) {
          ateTrail = true;
          nextVisited.delete(cellKey);
          if (wasStarMark) {
            const nextMarks = new Set(starMarksRef.current);
            nextMarks.delete(cellKey);
            starMarksRef.current = nextMarks;
            setStarMarks(nextMarks);
          }
          chainRef.current += 1;
          if (chainRef.current % 3 === 0) {
            const secs = Math.min(3, chainRef.current / 3);
            timeRef.current = Math.min(timeRef.current + secs, GAME_SECONDS + 10);
            setTimeLeft(timeRef.current);
            bonusRef.current += 100 * secs;
            setBonus(bonusRef.current);
            const floatId = Date.now() + chainRef.current;
            setFloatText({ id: floatId, text: `足あと×${chainRef.current} +${secs}秒`, x: next.x, y: next.y });
            later(() => setFloatText((prev) => (prev?.id === floatId ? null : prev)), 950);
            setMessage(`足あと×${chainRef.current}！ +${secs}秒`);
            flashExpr("joy", 500);
            sound.star();
            buzz(18);
          }
        } else {
          nextVisited.add(cellKey);
          chainRef.current = 0;
        }
        setChain(chainRef.current);
        visitedRef.current = nextVisited;
        setVisited(nextVisited);
        if (ateTrail) sound.foot(chainRef.current);
        else sound.step();

        // 星チェック
        const starKey = keyOf(next.x, next.y);
        if (mazeRef.current.stars.includes(starKey)) {
          const newMaze = { ...mazeRef.current, stars: mazeRef.current.stars.filter((s) => s !== starKey) };
          mazeRef.current = newMaze;
          setMaze(newMaze);
          // 集めた星は跡として盤面に残る（踏み直せば連鎖が伸びる）
          const nextMarks = new Set(starMarksRef.current);
          nextMarks.add(starKey);
          starMarksRef.current = nextMarks;
          setStarMarks(nextMarks);
          buzz(18);
          starsRef.current += 1;
          setStarsGot(starsRef.current);
          starsThisLevelRef.current += 1;
          const starSeconds = starsThisLevelRef.current >= 2 ? 3 : 2;
          timeRef.current = Math.min(timeRef.current + starSeconds, GAME_SECONDS + 10);
          setTimeLeft(timeRef.current);
          setMessage(starSeconds === 3 ? "星つづけてゲット！ +3秒" : "星ゲット！ +2秒");
          flashExpr("joy", 680);
          const floatId = Date.now();
          setFloatText({ id: floatId, text: `+${starSeconds}秒`, x: next.x, y: next.y });
          later(() => setFloatText((prev) => (prev?.id === floatId ? null : prev)), 950);
          sound.star();
        }

        i += 1;
        if (i < steps.length) {
          later(stepOnce, 62);
          return;
        }
        movingRef.current = false;
        setIsMoving(false);
        if (!(next.x === goal.x && next.y === goal.y)) setLandKey((k) => k + 1);
        // ゴール判定
        if (next.x === goal.x && next.y === goal.y) {
          clearsRef.current += 1;
          setClears(clearsRef.current);
          timeRef.current = Math.min(timeRef.current + 3, GAME_SECONDS + 10);
          setTimeLeft(timeRef.current);
          setCelebrating(true);
          celebratingRef.current = true;
          setBurstId((b) => b + 1);
          setMessage(`${clearsRef.current}面クリア！ +3秒`);
          sound.goal();
          buzz([24, 40, 24]);
          const advance = () => {
            if (pausedRef.current) { later(advance, 150); return; }
            setCelebrating(false);
            celebratingRef.current = false;
            if (phaseRef.current !== "playing") return;
            setupLevel(levelRef.current + 1);
            setMessage(isWindLevel(levelRef.current) ? "かぜの面！星がいっぱい" : "旗までダッシュ！");
            const queued = pendingRef.current.shift();
            if (queued) move(queued);
          };
          later(advance, 950);
          return;
        }
        const pending = pendingRef.current.shift();
        if (pending) move(pending);
      };
      stepOnce();
    },
    [later, setupLevel, sound, flashExpr],
  );
  const moveRef = useRef(move);
  moveRef.current = move;

  /* ---- タイマー ---- */
  useEffect(() => {
    if (phase !== "playing") return;
    let lastTick = Date.now();
    const id = window.setInterval(() => {
      const now = Date.now();
      // 実経過で減らす。ただし間隔が空いた分（非表示・固まり）は最大0.25秒までしか引かない
      const dt = Math.min(now - lastTick, 250) / 1000;
      lastTick = now;
      if (pausedRef.current || celebratingRef.current || finishedRef.current) return;
      timeRef.current = Math.max(0, timeRef.current - dt);
      setTimeLeft(timeRef.current);
      const ceil = Math.ceil(timeRef.current);
      if (ceil <= 5 && ceil >= 1 && ceil !== lastBeepRef.current) {
        lastBeepRef.current = ceil;
        sound.beep();
      }
      if (timeRef.current <= 0) finishGame();
    }, 100);
    return () => window.clearInterval(id);
  }, [phase, finishGame, sound]);

  /* ---- キーボード ---- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const map: Record<string, Dir> = {
        ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
        w: "up", s: "down", a: "left", d: "right",
      };
      const dir = map[e.key] ?? map[e.key.toLowerCase()];
      if (dir) {
        e.preventDefault();
        moveRef.current(dir);
        return;
      }
      if ((e.key === " " || e.key === "Enter") && phaseRef.current !== "playing") {
        if (e.repeat) return; // 押しっぱなしで結果画面から即再開しない
        e.preventDefault();
        startGame();
        return;
      }
      if ((e.key === "Escape" || e.key.toLowerCase() === "p") && phaseRef.current === "playing") {
        e.preventDefault();
        if (e.repeat) return; // 押しっぱなしで一時停止が往復しない
        setPausedBothRef.current(!pausedRef.current);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [startGame]);

  /* ---- 一時停止の出入り（タイマー・入力・誤タップ防止を一括管理） ---- */
  const setPausedBoth = useCallback((next: boolean) => {
    if (next) {
      overlayAtRef.current = Date.now();
      clearPointersRef.current(); // 停止前の指の動きを再開後に持ち越さない
    } else {
      if (Date.now() - overlayAtRef.current < 350) return; // 出現直後の誤タップで再開しない
      tapGuardUntilRef.current = Date.now() + 300;
      clearPointersRef.current();
    }
    pausedRef.current = next;
    setPaused(next);
  }, []);
  setPausedBothRef.current = setPausedBoth;

  /* ---- 画面を離れたら自動で一時停止（タイマーは進まない） ---- */
  useEffect(() => {
    const autoPause = () => {
      if (phaseRef.current === "playing" && !pausedRef.current) setPausedBothRef.current(true);
    };
    const onVisibility = () => { if (document.hidden) autoPause(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", autoPause);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", autoPause);
    };
  }, []);

  /* ---- スワイプ／タップ（画面全体で受ける。ステージ外からのはじきも拾う） ---- */
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const swipeRef = useRef<{
    id: number; x: number; y: number;
    startX: number; startY: number; startAt: number; swiped: boolean;
  } | null>(null);
  clearPointersRef.current = () => {
    pointersRef.current.clear();
    swipeRef.current = null;
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if (phaseRef.current !== "playing" || pausedRef.current) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button")) return; // ボタンはボタン自身が受ける
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (swipeRef.current) return; // 2本目は位置だけ追跡し、1本目が離れたら引き継ぐ
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 非対応環境では無視 */ }
    swipeRef.current = {
      id: e.pointerId, x: e.clientX, y: e.clientY,
      startX: e.clientX, startY: e.clientY, startAt: Date.now(), swiped: false,
    };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    const s = swipeRef.current;
    if (!s || s.id !== e.pointerId) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 18) return;
    const dir: Dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up";
    swipeRef.current = { ...s, x: e.clientX, y: e.clientY, swiped: true };
    move(dir);
  };
  const endPointer = (e: React.PointerEvent, cancelled: boolean) => {
    pointersRef.current.delete(e.pointerId);
    const s = swipeRef.current;
    if (!s || s.id !== e.pointerId) return;
    swipeRef.current = null;
    // 残っている指へ引き継ぐ（置き直し・2本指でも操作が途切れない）。
    // 引き継いだ指のリリースはタップ扱いにしない
    const nextEntry = pointersRef.current.entries().next().value as [number, { x: number; y: number }] | undefined;
    if (nextEntry) {
      const [nextId, pt] = nextEntry;
      try { e.currentTarget.setPointerCapture(nextId); } catch { /* 無視 */ }
      swipeRef.current = {
        id: nextId, x: pt.x, y: pt.y,
        startX: pt.x, startY: pt.y, startAt: Date.now(), swiped: true,
      };
      return;
    }
    // タップ（短く・ほぼ動かない）は、鳥から見たタップ方向へ滑る
    if (cancelled || s.swiped || Date.now() - s.startAt > 450) return;
    if (Date.now() < tapGuardUntilRef.current) return; // 開始・再開直後の二度押しを移動にしない
    if (Math.hypot(e.clientX - s.startX, e.clientY - s.startY) > 14) return;
    if (phaseRef.current !== "playing" || pausedRef.current) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    // タップはステージ近辺だけ（HUD等の誤タップで動かない）。フリックは画面全体で受ける
    if (e.clientX < rect.left - 24 || e.clientX > rect.right + 24 ||
        e.clientY < rect.top - 24 || e.clientY > rect.bottom + 24) return;
    const m = mazeRef.current;
    const birdX = rect.left + ((posRef.current.x + 1) / (m.size + 1)) * rect.width;
    const birdY = rect.top + ((posRef.current.y + 1.14) / (m.size + 1)) * rect.height;
    const dx = e.clientX - birdX;
    const dy = e.clientY - birdY;
    if (Math.hypot(dx, dy) < 14) return;
    move(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up");
  };
  const onPointerUp = (e: React.PointerEvent) => endPointer(e, false);
  const onPointerCancel = (e: React.PointerEvent) => endPointer(e, true);

  const toggleSound = () => {
    setSoundOn((prev) => {
      const next = !prev;
      try { localStorage.setItem("meiro-sound", next ? "on" : "off"); } catch { /* ignore */ }
      return next;
    });
  };

  const best = savedBest ?? bestQuery.data?.best ?? null;
  const rank = rankOf(clears, starsGot, bonus);
  const score = scoreOf(clears, starsGot, bonus);
  const size = maze.size;
  const goal = goalOf(size);
  const timeCeil = Math.ceil(timeLeft);
  const urgent = phase === "playing" && timeLeft <= 10;
  /* 視差: 鳥の位置で遠景は遅く、前景は速くずれる */
  const parX = size > 1 ? pos.x / (size - 1) - 0.5 : 0;
  const parY = size > 1 ? pos.y / (size - 1) - 0.5 : 0;
  const birdExpression: Expression =
    exprOverride ?? (celebrating ? "joy" : isMoving ? "focus" : phase === "playing" && timeLeft <= 5 ? "frustration" : "normal");

  /* 壁の線分 */
  const wallLines = useMemo(() => {
    const lines: { x1: number; y1: number; x2: number; y2: number }[] = [];
    for (let y = 0; y < maze.size; y++) {
      for (let x = 0; x < maze.size; x++) {
        const cell = maze.cells[y]?.[x];
        if (!cell) continue;
        if (cell.walls[0]) lines.push({ x1: x, y1: y, x2: x + 1, y2: y });
        if (cell.walls[3]) lines.push({ x1: x, y1: y, x2: x, y2: y + 1 });
        if (x === maze.size - 1 && cell.walls[1]) lines.push({ x1: x + 1, y1: y, x2: x + 1, y2: y + 1 });
        if (y === maze.size - 1 && cell.walls[2]) lines.push({ x1: x, y1: y + 1, x2: x + 1, y2: y + 1 });
      }
    }
    return lines;
  }, [maze]);

  // pointerdown即判定。後続clickは押下トークンで1回だけ無効化する
  // （長押し後に離しても二重に動かず、キーボードのclickは通常どおり動く）
  const dpadTokensRef = useRef(new Map<Dir, Set<number>>());
  const dpadProps = (dir: Dir) => ({
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      e.preventDefault();
      const tokens = dpadTokensRef.current.get(dir) ?? new Set<number>();
      tokens.add(e.pointerId);
      dpadTokensRef.current.set(dir, tokens);
      move(dir);
    },
    onPointerUp: (e: React.PointerEvent) => {
      // clickが来なかった場合（指をずらして離した等）にトークンを残さない
      window.setTimeout(() => dpadTokensRef.current.get(dir)?.delete(e.pointerId), 80);
    },
    onPointerCancel: (e: React.PointerEvent) => {
      dpadTokensRef.current.get(dir)?.delete(e.pointerId);
    },
    onClick: () => {
      const tokens = dpadTokensRef.current.get(dir);
      if (tokens && tokens.size > 0) {
        const first = tokens.values().next().value as number;
        tokens.delete(first);
        return;
      }
      move(dir);
    },
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  });
  const dpadBtn =
    "flex h-14 [@media(max-height:640px)]:h-11 items-center justify-center rounded-[16px] border-2 border-[#26313B] bg-[#3E7CB1] text-[#F6EFE0] shadow-[0_4px_0_#26313B] transition active:translate-y-1 active:bg-[#E8A13A] active:shadow-none disabled:opacity-40 disabled:active:translate-y-0 disabled:active:bg-[#3E7CB1] disabled:active:shadow-[0_4px_0_#26313B] touch-manipulation select-none";

  return (
    <OneScreen maxWidth="430px" className="garden-bg no-callout touch-none px-3 pt-3 pb-4 text-[#F6EFE0] select-none overscroll-none"
      onPointerDown={onPointerDown} onPointerMove={onPointerMove}
      onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
      onContextMenu={(e) => e.preventDefault()}>
      {/* HUD: 1枚の面に区切り線。時間だけ大きく */}
      <header className="shrink-0 overflow-hidden rounded-[16px] border-2 border-[#3E7CB1] bg-[#26313B]">
        <div className="flex items-stretch">
          <div className="flex w-[58px] shrink-0 flex-col items-center justify-center py-1.5">
            <span className="text-[11px] font-bold text-[#B9D2E4]">面</span>
            <span className="num text-xl leading-6 font-black">{phase === "title" ? "–" : level}</span>
          </div>
          <div className="flex flex-1 flex-col items-center justify-center border-l-2 border-[#26313B] py-1">
            <span className="text-[11px] font-bold text-[#B9D2E4]">のこり時間</span>
            <span className={`num text-[36px] leading-9 [@media(max-height:640px)]:text-[30px] [@media(max-height:640px)]:leading-8 font-black ${urgent ? "urgent text-[#E8A13A]" : "text-[#FFC93C]"}`}>
              {phase === "title" ? GAME_SECONDS : timeCeil}
              <span className="ml-0.5 text-base font-black">秒</span>
            </span>
          </div>
          <div className="flex w-[58px] shrink-0 flex-col items-center justify-center border-l-2 border-[#26313B] py-1.5">
            <span className="flex items-center gap-1 text-[11px] font-bold text-[#B9D2E4]">
              <StarIcon size={12} /> 星
            </span>
            <span className="num text-xl leading-6 font-black">{starsGot}</span>
          </div>
          <div className="flex w-[62px] shrink-0 flex-col items-center justify-center border-l-2 border-[#26313B] py-1.5">
            <span className="text-[11px] font-bold text-[#B9D2E4]">クリア</span>
            <span className="num text-xl leading-6 font-black">{clears}<span className="text-sm font-bold">面</span></span>
          </div>
          <div className="flex shrink-0 flex-col justify-center gap-1.5 border-l-2 border-[#26313B] px-1.5 py-1.5">
            <button type="button" onClick={toggleSound} aria-label={soundOn ? "音を消す" : "音を出す"}
              className="flex h-10 w-12 touch-manipulation items-center justify-center rounded-[16px] border-2 border-[#26313B] bg-[#3E7CB1] transition active:bg-[#E8A13A]">
              {soundOn ? (
                <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" /><path d="M16 8.5a5 5 0 010 7M18.5 6a8.5 8.5 0 010 12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
              ) : (
                <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" /><path d="M16 9l6 6M22 9l-6 6" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
              )}
            </button>
            <button type="button" disabled={phase !== "playing"}
              onClick={() => setPausedBoth(true)}
              aria-label="一時停止"
              className="flex h-10 w-12 touch-manipulation items-center justify-center rounded-[16px] border-2 border-[#26313B] bg-[#3E7CB1] transition active:bg-[#E8A13A] disabled:opacity-40">
              <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="4" width="5" height="16" rx="1.5" fill="currentColor" /><rect x="14" y="4" width="5" height="16" rx="1.5" fill="currentColor" /></svg>
            </button>
          </div>
        </div>
        {/* タイマーバー: 面の底辺。色は黄1色、切迫したら橙 */}
        <div className="h-3 border-t-2 border-[#26313B] bg-[#3E7CB1]" role="progressbar"
          aria-label="のこり時間" aria-valuemin={0} aria-valuemax={GAME_SECONDS} aria-valuenow={timeCeil}>
          <div className={`h-full transition-[width] duration-100 ease-linear ${urgent ? "bg-[#E8A13A]" : "bg-[#FFC93C]"}`}
            style={{ width: `${Math.min(100, (timeLeft / GAME_SECONDS) * 100)}%` }} />
        </div>
      </header>

      {/* ステージ */}
      <OneScreen.Fill className="stage-fill flex flex-col items-center justify-center gap-3 py-2">
        <div
          ref={stageRef}
          className="stage-size relative aspect-square shrink-0 overflow-hidden rounded-[16px] border-[3px] border-[#3E7CB1] shadow-[0_8px_0_rgba(0,0,0,0.35)]"
          role="application"
          aria-label="迷路ステージ。スワイプかタップで移動できます"
        >
          {/* レイヤー1: 遠景（視差は小さい） */}
          <div className="pointer-events-none absolute -inset-[10px] opacity-75" aria-hidden="true"
            style={{ transform: `translate(${parX * -6}px, ${parY * -4}px)`, transition: "transform 380ms ease-out" }}>
            <FarLayer size={size} />
          </div>
          {/* レイヤー3: 近景・地面 */}
          <FloorLayer size={size} visited={visited} starMarks={starMarks} goal={goal} />
          {/* レイヤー2: 中景（生け垣） */}
          <HedgeLayer size={size} wallLines={wallLines} />
          {/* レイヤー3: 近景・アイテム（星・旗・立て札） */}
          <ItemsLayer size={size} stars={maze.stars} goal={goal} />

          {/* 主人公の鳥（近景） */}
          <div className="pointer-events-none absolute z-10 p-[0.5%]"
            style={{
              width: `${108 / (size + 1)}%`, height: `${108 / (size + 1)}%`,
              left: `${((pos.x + 0.46) / (size + 1)) * 100}%`, top: `${((pos.y + 0.6) / (size + 1)) * 100}%`,
              transition: "left 92ms cubic-bezier(0.3, 0.7, 0.4, 1), top 92ms cubic-bezier(0.3, 0.7, 0.4, 1)",
            }}
            aria-hidden="true">
            {isMoving && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/3"
                style={{ transform: `scaleX(${facing === "left" ? -1 : 1})` }}>
                {[0, 1, 2].map((i) => (
                  <span key={i} className="dust-puff absolute bottom-[6%] left-[8%] rounded-full bg-[#F6EFE0]"
                    style={{ width: 10 - i * 2, height: 10 - i * 2, animationDelay: `${i * 0.14}s` }} />
                ))}
              </div>
            )}
            <Bird facing={facing} bumpKey={bumpKey} landKey={landKey} expression={birdExpression}
              state={celebrating ? "celebrate" : isMoving ? "run" : "idle"} />
          </div>

          {/* レイヤー4: 前景（視差は大きい） */}
          <div className="pointer-events-none absolute -inset-[10px] z-[15] opacity-85" aria-hidden="true"
            style={{ transform: `translate(${parX * 9}px, ${parY * 6}px)`, transition: "transform 380ms ease-out" }}>
            <ForegroundLayer size={size} />
          </div>

          {/* 前景エフェクト: 星取得のきらめき＋フロート表示 */}
          {floatText && <SparkleBurst id={floatText.id} x={floatText.x} y={floatText.y} size={size} />}
          {floatText && (
            <div key={floatText.id} className="float-up pointer-events-none absolute z-20 text-xl font-black text-[#E8A13A] drop-shadow-[0_2px_0_#F6EFE0]"
              style={{ left: `${((floatText.x + 1) / (size + 1)) * 100}%`, top: `${((floatText.y + 0.68) / (size + 1)) * 100}%` }}
              aria-hidden="true">
              {floatText.text}
            </div>
          )}

          {/* かぜの面: 風の筋だけが流れる（背景は空気、判断は星の数） */}
          {phase === "playing" && isWindLevel(level) && (
            <div className="pointer-events-none absolute inset-0 z-[12] overflow-hidden" aria-hidden="true">
              {[16, 38, 60, 82].map((top, i) => (
                <span key={top} className="wind-streak absolute left-0 h-[3px] w-[54px] rounded-full bg-[#F6EFE0]"
                  style={{ top: `${top}%`, animationDelay: `${i * 0.45}s` }} />
              ))}
            </div>
          )}

          {/* 足あと連鎖: 次の山まであと何歩かだけを小さく出す */}
          {phase === "playing" && chain > 0 && (
            <div className="pointer-events-none absolute top-2 left-2 z-20 flex items-center gap-1.5 rounded-full border-2 border-[#26313B] bg-[#26313B] px-2.5 py-1"
              role="status" aria-label={`足あと連鎖${chain}`}>
              <span className="flex gap-1" aria-hidden="true">
                {[0, 1, 2].map((i) => (
                  <span key={i} className={`h-2 w-2 rounded-full ${i < chain % 3 || chain % 3 === 0 ? "bg-[#FFC93C]" : "bg-[#3E7CB1]"}`} />
                ))}
              </span>
              <span className="num text-xs font-black text-[#F6EFE0]">×{chain}</span>
            </div>
          )}

          <Confetti burstId={burstId} />

          {/* クリア演出 */}
          {celebrating && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center" aria-hidden="true">
              <div className="pop-in rounded-[16px] border-[3px] border-[#26313B] bg-[#E8A13A] px-7 py-2.5 text-[28px] font-black text-[#F6EFE0] shadow-[0_6px_0_#26313B]">
                クリア！
              </div>
            </div>
          )}

          {/* タイトル: 鳥と題字が主役。説明は線で区切るだけ */}
          {phase === "title" && (
            <div className="absolute inset-0 z-30 flex touch-pan-y overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden bg-[#26313B] px-6 py-3 text-center">
              <div className="relative m-auto flex w-full flex-col items-center">
                <div className="rise-in mt-1 flex items-center gap-1" style={{ animationDelay: "0.05s" }}>
                  <div className="h-[76px] w-[76px] shrink-0 [@media(max-height:640px)]:h-[40px] [@media(max-height:640px)]:w-[40px]" aria-hidden="true">
                    <Bird facing="right" bumpKey={0} state="run" expression="joy" />
                  </div>
                  <h1 className="text-left text-[40px] leading-[1.05] font-black text-[#F6EFE0] [@media(max-height:640px)]:text-[28px]">
                    めいろ<br /><span className="text-[#FFC93C]">ダッシュ</span>
                  </h1>
                </div>
                {/* フックは1文だけ。星・かぜの面は遊ぶうちに分かる */}
                <p className="rise-in mt-3 max-w-[300px] text-center text-[16px] leading-6 font-black text-[#F6EFE0] [@media(max-height:640px)]:mt-2 [@media(max-height:640px)]:text-[14px] [@media(max-height:640px)]:leading-5"
                  style={{ animationDelay: "0.15s" }}>
                  60秒、滑って旗へ。<br />
                  自分の<span className="text-[#FFC93C]">足あと</span>を踏み直すと、<br />
                  時間が増える。
                </p>
                {best && (
                  <p className="num rise-in mt-2.5 [@media(max-height:640px)]:mt-1.5 rounded-[16px] border-2 border-[#26313B] bg-[#FFC93C] px-4 py-0.5 [@media(max-height:640px)]:py-0 text-sm [@media(max-height:640px)]:text-xs font-black text-[#26313B]" style={{ animationDelay: "0.2s" }}>
                    ベスト {best.clears}面 ・ 星{best.stars}個 ・ {best.rank}ランク
                  </p>
                )}
                <button type="button" onClick={startGame}
                  className="rise-in mt-3 [@media(max-height:640px)]:mt-2 min-h-[52px] [@media(max-height:640px)]:min-h-[44px] w-full max-w-[280px] touch-manipulation rounded-[16px] border-[3px] border-[#26313B] bg-[#E8A13A] text-[24px] [@media(max-height:640px)]:text-[20px] font-black text-[#F6EFE0] shadow-[0_6px_0_#26313B] transition active:translate-y-1 active:shadow-[0_2px_0_#26313B]"
                  style={{ animationDelay: "0.25s" }}>
                  スタート！
                </button>
              </div>
            </div>
          )}

          {/* 一時停止 */}
          {phase === "playing" && paused && (
            <div className="absolute inset-0 z-30 flex touch-pan-y overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden bg-[#26313B] px-6 py-3 text-center"><div className="m-auto flex w-full flex-col items-center">
              <div className="h-[72px] w-[72px] [@media(max-height:640px)]:h-[52px] [@media(max-height:640px)]:w-[52px]" aria-hidden="true">
                <Bird facing="right" bumpKey={0} state="idle" expression="normal" />
              </div>
              <p className="mt-1 text-[32px] leading-9 font-black text-[#F6EFE0] [@media(max-height:640px)]:text-[26px] [@media(max-height:640px)]:leading-8">ひとやすみ</p>
              <button type="button" onClick={() => setPausedBoth(false)}
                className="mt-4 min-h-[52px] [@media(max-height:640px)]:min-h-[48px] w-full max-w-[260px] touch-manipulation rounded-[16px] border-[3px] border-[#26313B] bg-[#E8A13A] text-xl font-black text-[#F6EFE0] shadow-[0_6px_0_#26313B] transition active:translate-y-1 active:shadow-[0_2px_0_#26313B]">
                つづける
              </button>
              <button type="button" onClick={startGame}
                className="mt-3 min-h-[48px] [@media(max-height:640px)]:min-h-[44px] w-full max-w-[260px] touch-manipulation rounded-[16px] border-2 border-[#3E7CB1] bg-[#26313B] text-base font-black text-[#F6EFE0] transition active:bg-[#3E7CB1]">
                最初からやり直す
              </button>
              <button type="button" onClick={goTitle}
                className="mt-2.5 min-h-[48px] [@media(max-height:640px)]:min-h-[44px] w-full max-w-[260px] touch-manipulation rounded-[16px] border-2 border-[#3E7CB1] bg-[#26313B] text-base font-black text-[#F6EFE0] transition active:bg-[#3E7CB1]">
                タイトルへ戻る
              </button>
            </div></div>
          )}

          {/* 結果: 鳥の表情とランクが主役 */}
          {phase === "result" && (
            <div className="absolute inset-0 z-30 flex touch-pan-y overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden bg-[#26313B] px-6 py-3 text-center"><div className="m-auto flex w-full flex-col items-center">
              <p className="flex items-center gap-2 text-sm font-black text-[#B9D2E4] [@media(max-height:640px)]:hidden">
                <span className="inline-block h-[3px] w-7 rounded-[16px] bg-[#FFC93C]" aria-hidden="true" />
                タイムアップ
                <span className="inline-block h-[3px] w-7 rounded-[16px] bg-[#FFC93C]" aria-hidden="true" />
              </p>
              <div className="relative mt-2 [@media(max-height:640px)]:mt-0">
                <div className={saveError ? "h-[58px] w-[58px] [@media(max-height:640px)]:h-[40px] [@media(max-height:640px)]:w-[40px]" : "h-[74px] w-[74px] [@media(max-height:640px)]:h-[44px] [@media(max-height:640px)]:w-[44px]"} aria-hidden="true">
                  <Bird facing="right" bumpKey={0}
                    state={rank === "S" || rank === "A" ? "celebrate" : "idle"}
                    expression={rank === "S" || rank === "A" ? "joy" : rank === "B" ? "normal" : "frustration"} />
                </div>
                <div className="stamp-in absolute -right-8 -bottom-2 flex h-[52px] w-[52px] [@media(max-height:640px)]:h-[42px] [@media(max-height:640px)]:w-[42px] items-center justify-center rounded-full border-[5px] border-[#FFC93C] bg-[#26313B] text-[30px] [@media(max-height:640px)]:text-[24px] font-black text-[#FFC93C]"
                  aria-label={`${rank}ランク`}>
                  {rank}
                </div>
              </div>
              <p className="num mt-2 [@media(max-height:640px)]:mt-1 flex items-center gap-2.5 text-[36px] leading-none font-black text-[#F6EFE0] [@media(max-height:640px)]:text-[26px]">
                <span>{score.toLocaleString()}<span className="ml-1 text-lg">点</span></span>
                {isNewRecord && score > 0 && (
                  <span className="pop-in rounded-[16px] border-2 border-[#26313B] bg-[#E8A13A] px-3 py-1 text-sm font-black text-[#F6EFE0]">新記録！</span>
                )}
              </p>
              <div className="mt-3 [@media(max-height:640px)]:mt-1 grid w-full max-w-[300px] grid-cols-2">
                <div className="border-r-2 border-[#3E7CB1] px-3">
                  <p className="text-xs font-bold text-[#B9D2E4] [@media(max-height:640px)]:hidden">クリア面数</p>
                  <p className="num text-[26px] leading-8 [@media(max-height:640px)]:text-[22px] [@media(max-height:640px)]:leading-7 font-black text-[#F6EFE0]">{clears}<span className="text-sm">面</span></p>
                </div>
                <div className="px-3">
                  <p className="flex items-center justify-center gap-1 text-xs font-bold text-[#B9D2E4] [@media(max-height:640px)]:hidden"><StarIcon size={13} />集めた星</p>
                  <p className="num text-[26px] leading-8 [@media(max-height:640px)]:text-[22px] [@media(max-height:640px)]:leading-7 font-black text-[#F6EFE0]">{starsGot}<span className="text-sm">個</span></p>
                </div>
              </div>
              <p className={`num mt-2 text-sm font-bold text-[#B9D2E4] ${saveError ? "[@media(max-height:640px)]:hidden" : ""}`} role="status">
                {saveMutation.isPending
                  ? "記録を保存中…"
                  : saveError
                    ? "記録を保存できませんでした"
                    : best
                      ? `ベスト ${best.clears}面 ・ 星${best.stars}個 ・ ${best.score.toLocaleString()}点（${best.plays}回プレイ）`
                      : ""}
              </p>
              {saveError && lastResultRef.current && (
                <button type="button" disabled={saveMutation.isPending}
                  onClick={() => {
                    setSaveError(false);
                    if (lastResultRef.current) saveMutation.mutate(lastResultRef.current);
                  }}
                  className="mt-2 [@media(max-height:640px)]:mt-1.5 min-h-[44px] [@media(max-height:640px)]:min-h-[38px] w-full max-w-[280px] touch-manipulation rounded-[16px] border-2 border-[#FFC93C] bg-[#26313B] text-base font-black text-[#FFC93C] transition active:bg-[#3E7CB1] disabled:opacity-50">
                  記録の保存をもう一度試す
                </button>
              )}
              <button type="button" onClick={startGame}
                className="mt-3 [@media(max-height:640px)]:mt-2 min-h-[52px] [@media(max-height:640px)]:min-h-[44px] w-full max-w-[280px] touch-manipulation rounded-[16px] border-[3px] border-[#26313B] bg-[#E8A13A] text-[23px] [@media(max-height:640px)]:text-[20px] font-black text-[#F6EFE0] shadow-[0_6px_0_#26313B] transition active:translate-y-1 active:shadow-[0_2px_0_#26313B]">
                もう一回！
              </button>
              <button type="button" onClick={goTitle}
                className="mt-2.5 [@media(max-height:640px)]:mt-1.5 min-h-[44px] [@media(max-height:640px)]:min-h-[40px] w-full max-w-[280px] touch-manipulation rounded-[16px] border-2 border-[#3E7CB1] bg-[#26313B] text-base font-black text-[#F6EFE0] transition active:bg-[#3E7CB1]">
                タイトルへ
              </button>
            </div></div>
          )}
        </div>
        {/* スコアは箱にせず1行で */}
        <p className="num shrink-0 text-center text-sm font-bold text-[#B9D2E4]" aria-label="スコア情報">
          スコア <span className="text-base font-black text-[#F6EFE0]">{score.toLocaleString()}点</span>
          <span className="mx-2 text-[#3E7CB1]">|</span>
          ランク <span className="text-base font-black text-[#FFC93C]">{phase === "title" ? "–" : rank}</span>
          <span className="mx-2 text-[#3E7CB1]">|</span>
          ベスト <span className="text-base font-black text-[#F6EFE0]">{best ? `${best.score.toLocaleString()}点` : "–"}</span>
        </p>
      </OneScreen.Fill>

      {/* メッセージ */}
      <p className="flex h-8 [@media(max-height:640px)]:h-7 shrink-0 items-center justify-center text-center text-base font-black text-[#F6EFE0]" role="status" aria-live="polite">
        {message}
      </p>

      {/* 十字ボタン */}
      <nav className="mx-auto grid w-[216px] shrink-0 grid-cols-3 gap-2" aria-label="移動ボタン">
        <span aria-hidden="true" />
        <button type="button" className={dpadBtn} disabled={phase !== "playing" || paused}
          {...dpadProps("up")} aria-label="上へ移動">
          <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5l7 8H5z" fill="currentColor" /></svg>
        </button>
        <span aria-hidden="true" />
        <button type="button" className={dpadBtn} disabled={phase !== "playing" || paused}
          {...dpadProps("left")} aria-label="左へ移動">
          <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l8-7v14z" fill="currentColor" /></svg>
        </button>
        <button type="button" className={dpadBtn} disabled={phase !== "playing" || paused}
          {...dpadProps("down")} aria-label="下へ移動">
          <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19L5 11h14z" fill="currentColor" /></svg>
        </button>
        <button type="button" className={dpadBtn} disabled={phase !== "playing" || paused}
          {...dpadProps("right")} aria-label="右へ移動">
          <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12l-8 7V5z" fill="currentColor" /></svg>
        </button>
      </nav>
    </OneScreen>
  );
}
