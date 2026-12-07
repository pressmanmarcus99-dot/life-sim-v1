// LANDSCAPING: mow the lawn of an estate with a ride-on mower. The deck cuts the grass under it only while the blades
// are switched on (Space toggles them), flower beds and sprinkler heads must not be mown, the pond must be avoided
// and the clock is running. Coverage is measured on a real grid of grass cells.
//
// Metres, x east, y north. Pure and deterministic (see sim.ts).
import { DT, packInput, rng, registerJob, unpackInput, type JobInput, type JobResult, type JobSim } from './sim';

export const LAWN = { x0: -18, y0: -12, x1: 18, y1: 12 };
export const CELL = 1;
export const COLS = LAWN.x1 - LAWN.x0;
export const ROWS = LAWN.y1 - LAWN.y0;
export const TIME_LIMIT = 170;
export const DECK = 1.5; // cutting width

export interface Circle {
  x: number;
  y: number;
  r: number;
}
export interface Layout {
  beds: Circle[];
  trees: Circle[];
  sprinklers: Circle[];
  pond: { x0: number; y0: number; x1: number; y1: number };
}

export function layoutFor(seed: number): Layout {
  const r = rng(seed ^ 0x1a2b);
  const beds: Circle[] = [];
  const trees: Circle[] = [];
  const sprinklers: Circle[] = [];
  const spots: Array<[number, number]> = [[-10, 6], [8, 7], [-6, -6], [11, -4], [0, 1], [-14, -3], [4, -8]];
  for (let i = spots.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [spots[i], spots[j]] = [spots[j], spots[i]];
  }
  beds.push({ x: spots[0][0], y: spots[0][1], r: 1.6 }, { x: spots[1][0], y: spots[1][1], r: 1.3 });
  trees.push({ x: spots[2][0], y: spots[2][1], r: 0.7 }, { x: spots[3][0], y: spots[3][1], r: 0.7 });
  sprinklers.push({ x: spots[4][0], y: spots[4][1], r: 0.3 }, { x: spots[5][0], y: spots[5][1], r: 0.3 }, { x: spots[6][0], y: spots[6][1], r: 0.3 });
  const px = -4 + Math.floor(r() * 8);
  return { beds, trees, sprinklers, pond: { x0: px, y0: 8.5, x1: px + 5, y1: 11.5 } };
}

export interface MowerState {
  x: number;
  y: number;
  yaw: number;
  speed: number;
  bladesOn: boolean;
  /** 1 = tall grass, 0 = cut. Row-major, row 0 at the south edge. */
  grass: Uint8Array;
  cut: number;
  total: number;
  layout: Layout;
  mistakes: number;
  time: number;
  events: string[];
  lastMistake: number;
  /** Cells cut since the last time the renderer asked. */
  version: number;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const inCircle = (c: Circle, x: number, y: number, pad = 0) => Math.hypot(x - c.x, y - c.y) < c.r + pad;
const inPond = (l: Layout, x: number, y: number, pad = 0) => x > l.pond.x0 - pad && x < l.pond.x1 + pad && y > l.pond.y0 - pad && y < l.pond.y1 + pad;

export class MowerJob implements JobSim<MowerState> {
  readonly id = 'mower';
  readonly limit = TIME_LIMIT;
  tick = 0;
  done = false;
  private s: MowerState;
  private prevAct = 0;
  private cool = 0;
  private stuck = 0;
  private hitBed = new Set<number>();

  constructor(seed: number) {
    const layout = layoutFor(seed);
    const grass = new Uint8Array(COLS * ROWS).fill(1);
    let total = 0;
    for (let j = 0; j < ROWS; j++)
      for (let i = 0; i < COLS; i++) {
        const x = LAWN.x0 + i + 0.5;
        const y = LAWN.y0 + j + 0.5;
        const blocked = layout.beds.some((c) => inCircle(c, x, y, 0.4)) || layout.trees.some((c) => inCircle(c, x, y, 0.3)) || layout.sprinklers.some((c) => inCircle(c, x, y, 0.5)) || inPond(layout, x, y);
        if (blocked) grass[j * COLS + i] = 0;
        else total++;
      }
    // cells that are not grass start "cut" so they never count; track which are real with a separate mask
    this.real = grass.slice();
    this.s = { x: LAWN.x0 + 2, y: LAWN.y0 + 2, yaw: 0, speed: 0, bladesOn: false, grass, cut: 0, total, layout, mistakes: 0, time: 0, events: [], lastMistake: -99, version: 0 };
  }
  private real: Uint8Array;

  state(): MowerState {
    return this.s;
  }

  private mistake(msg: string): void {
    this.s.mistakes++;
    this.s.lastMistake = this.s.time;
    this.s.events.push(msg);
    if (this.s.events.length > 8) this.s.events.shift();
  }

  step(raw: JobInput): void {
    if (this.done) return;
    const inp = unpackInput(packInput(raw));
    const s = this.s;
    this.tick++;
    s.time = this.tick * DT;
    this.cool = Math.max(0, this.cool - DT);
    if (inp.act > 0 && this.prevAct <= 0) s.bladesOn = !s.bladesOn;
    this.prevAct = inp.act;

    if (this.stuck > 0) {
      this.stuck -= DT;
      s.speed = 0;
    } else {
      const vmax = s.bladesOn ? 2.6 : 3.6;
      const want = inp.fwd * vmax;
      const a = want === 0 ? 3.5 : 3.0;
      if (s.speed < want) s.speed = Math.min(want, s.speed + a * DT);
      else if (s.speed > want) s.speed = Math.max(want, s.speed - a * DT);
      // zero-turn: it can pivot nearly on the spot, a little slower while cutting
      s.yaw = wrap(s.yaw + inp.turn * (s.bladesOn ? 1.5 : 1.9) * DT * (0.35 + Math.min(1, Math.abs(s.speed) / 1.2) * 0.65));
    }
    const px = s.x;
    const py = s.y;
    s.x += Math.cos(s.yaw) * s.speed * DT;
    s.y += Math.sin(s.yaw) * s.speed * DT;
    // fence around the lawn
    if (s.x < LAWN.x0 + 0.6 || s.x > LAWN.x1 - 0.6 || s.y < LAWN.y0 + 0.6 || s.y > LAWN.y1 - 0.6) {
      s.x = Math.max(LAWN.x0 + 0.6, Math.min(LAWN.x1 - 0.6, s.x));
      s.y = Math.max(LAWN.y0 + 0.6, Math.min(LAWN.y1 - 0.6, s.y));
      s.speed *= -0.2;
    }
    // trees are solid
    for (const t of s.layout.trees) {
      if (inCircle(t, s.x, s.y, 0.9)) {
        s.x = px;
        s.y = py;
        if (Math.abs(s.speed) > 0.8 && this.cool <= 0) {
          this.mistake('hit a tree');
          this.cool = 0.8;
        }
        s.speed *= -0.3;
      }
    }
    // the pond swallows the mower for a few seconds
    if (inPond(s.layout, s.x, s.y, 0.2) && this.stuck <= 0) {
      this.mistake('drove into the pond');
      this.stuck = 4;
      s.bladesOn = false;
      s.x = px;
      s.y = py;
    }
    // blades: cut the cells under the deck; flower beds and sprinklers under spinning blades are mistakes
    if (s.bladesOn && Math.abs(s.speed) > 0.05) {
      const c = Math.cos(s.yaw);
      const sn = Math.sin(s.yaw);
      for (let u = -0.4; u <= 0.4; u += 0.4) {
        for (let v = -DECK / 2; v <= DECK / 2 + 1e-6; v += 0.5) {
          const wx = s.x + c * (0.9 + u) - sn * v;
          const wy = s.y + sn * (0.9 + u) + c * v;
          const i = Math.floor(wx - LAWN.x0);
          const j = Math.floor(wy - LAWN.y0);
          if (i < 0 || j < 0 || i >= COLS || j >= ROWS) continue;
          const k = j * COLS + i;
          if (this.real[k] && !this.cutMask[k]) {
            this.cutMask[k] = 1;
            s.cut++;
            s.version++;
          }
          s.grass[k] = 0;
          s.layout.beds.forEach((b, bi) => {
            if (inCircle(b, wx, wy) && !this.hitBed.has(bi * 1000 + Math.floor(s.time / 2))) {
              this.hitBed.add(bi * 1000 + Math.floor(s.time / 2));
              this.mistake('mowed the flower bed');
            }
          });
          for (const q of s.layout.sprinklers) {
            if (inCircle(q, wx, wy, 0.1) && this.cool <= 0) {
              this.mistake('hit a sprinkler head');
              this.cool = 1;
            }
          }
        }
      }
    }
    if (s.cut >= s.total * 0.97 || s.time >= TIME_LIMIT) this.done = true;
  }
  private cutMask = new Uint8Array(COLS * ROWS);

  result(): JobResult {
    const s = this.s;
    const frac = s.total ? s.cut / s.total : 0;
    const complete = frac >= 0.97;
    const bonus = complete ? Math.round((TIME_LIMIT - s.time) * 0.8) : 0;
    const score = Math.max(0, Math.round(frac * 300) - s.mistakes * 15 + bonus);
    return { score, pay: Math.min(350, Math.round(score * 0.6)), stats: { mowed: Math.round(frac * 100), mistakes: s.mistakes, seconds: Math.round(s.time) }, complete };
  }
}

registerJob('mower', (seed) => new MowerJob(seed));
