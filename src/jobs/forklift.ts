// CONSTRUCTION: the material yard. Drive a forklift, slide the forks into pallets, lift them (off the ground or off
// the racks) and set each type down in its own bay at the build site. Nothing is scripted: the pallet is on your
// forks because the forks are under it, a load spills because you took a corner with it raised, and a crash is a
// crash because the machine hit something at speed.
//
// Metres, x east, y north, z up. Pure and deterministic (see sim.ts).
import { DT, packInput, rng, registerJob, unpackInput, type JobInput, type JobResult, type JobSim } from './sim';

export type PalletKind = 'steel' | 'brick' | 'lumber';
export const PALLET_KINDS: PalletKind[] = ['steel', 'brick', 'lumber'];

export const YARD = { x0: -22, y0: -15, x1: 22, y1: 15 };
export const RACK_LEVEL = 1.5;
export const RACK_CELLS: ReadonlyArray<{ x: number; y: number }> = [-12, -6, 0, 6, 12].map((x) => ({ x, y: 13.6 }));
export const RACK_FRONT = 13.4; // the forklift body stays out of the rack frame behind this line (the forks go in)
export const BAYS: ReadonlyArray<{ kind: PalletKind; x: number; y: number }> = [
  { kind: 'steel', x: 17.5, y: -8 },
  { kind: 'brick', x: 17.5, y: 0 },
  { kind: 'lumber', x: 17.5, y: 8 },
];
export const BAY_HALF = { x: 1.1, y: 0.9 };
/** Solid things: stacked shipping containers, the office cabin, a concrete mixer. */
export const OBSTACLES: ReadonlyArray<{ x0: number; y0: number; x1: number; y1: number; h: number }> = [
  { x0: -20, y0: -14, x1: -14, y1: -11, h: 5.2 },
  { x0: -10, y0: -14, x1: -4, y1: -11.5, h: 2.6 },
  { x0: 0, y0: -9, x1: 3, y1: -6, h: 3 },
  { x0: -6, y0: 2, x1: -3.5, y1: 4.5, h: 2.2 },
  { x0: 8, y0: -4, x1: 11, y1: -1.6, h: 2 },
];
export const TIME_LIMIT = 150;
export const PALLET = { len: 1.0, wid: 1.2, h: 0.9, gap: 0.15 };

export interface Pallet {
  id: number;
  kind: PalletKind;
  x: number;
  y: number;
  z: number;
  yaw: number;
  carried: boolean;
  damaged: boolean;
  delivered: boolean;
}
export interface ForkState {
  x: number;
  y: number;
  yaw: number;
  speed: number;
  steer: number;
  forkH: number;
  tilt: number;
  pallets: Pallet[];
  carrying: number;
  time: number;
  mistakes: number;
  events: string[];
  /** For the dashboard: when the last mistake happened. */
  lastMistake: number;
}

const FORK = { start: 1.1, tip: 2.3, carry: 1.75, maxH: 3.4, up: 0.75, down: 1.0 };
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Surfaces a pallet can rest on at (x, y): the ground, and the beams of the rack cell it is in. */
export function surfaces(x: number, y: number): number[] {
  const out = [0];
  for (const c of RACK_CELLS) if (Math.abs(x - c.x) < 1.2 && Math.abs(y - c.y) < 1.1) return [0, RACK_LEVEL, RACK_LEVEL * 2];
  return out;
}
const supportBelow = (x: number, y: number, z: number): number => {
  let s = 0;
  for (const h of surfaces(x, y)) if (h <= z + 1e-6 && h > s) s = h;
  return s;
};

export class ForkliftJob implements JobSim<ForkState> {
  readonly id = 'forklift';
  readonly limit = TIME_LIMIT;
  tick = 0;
  done = false;
  private s: ForkState;
  private cool = 0;
  private spillCool = 0;
  private yawRate = 0;

  constructor(seed: number) {
    const r = rng(seed ^ 0x5eed);
    const kinds: PalletKind[] = [];
    for (const k of PALLET_KINDS) kinds.push(k, k);
    for (let i = kinds.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [kinds[i], kinds[j]] = [kinds[j], kinds[i]];
    }
    const spots = [
      [-4, -3], [4, 7], [-14, 5], [6, -10], [-17, -5], [12, 5], [-8, 8], [2, 2], [-1, -12],
    ];
    for (let i = spots.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [spots[i], spots[j]] = [spots[j], spots[i]];
    }
    const cells = RACK_CELLS.map((c, i) => i);
    for (let i = cells.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [cells[i], cells[j]] = [cells[j], cells[i]];
    }
    const pallets: Pallet[] = [];
    for (let i = 0; i < 6; i++) {
      if (i < 3) {
        const [x, y] = spots[i];
        pallets.push({ id: i, kind: kinds[i], x, y, z: 0, yaw: Math.floor(r() * 8) * (Math.PI / 4), carried: false, damaged: false, delivered: false });
      } else {
        const c = RACK_CELLS[cells[i - 3]];
        pallets.push({ id: i, kind: kinds[i], x: c.x, y: c.y, z: RACK_LEVEL, yaw: Math.PI / 2, carried: false, damaged: false, delivered: false });
      }
    }
    this.s = { x: 0, y: -2.5, yaw: 0, speed: 0, steer: 0, forkH: 0, tilt: 0, pallets, carrying: -1, time: 0, mistakes: 0, events: [], lastMistake: -99 };
  }

  state(): ForkState {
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
    // A keyboard has three states per key; the recording keeps exactly that, so replays are exact.
    const inp = unpackInput(packInput(raw));
    const s = this.s;
    this.tick++;
    s.time = this.tick * DT;
    this.cool = Math.max(0, this.cool - DT);
    this.spillCool = Math.max(0, this.spillCool - DT);

    // ---- drive
    const loaded = s.carrying >= 0;
    const vmax = (loaded ? 3.2 : 4.4) * (s.forkH > 1.4 ? 0.8 : 1);
    const want = inp.fwd * vmax;
    const a = want === 0 ? 3.0 : Math.sign(want) !== Math.sign(s.speed) && s.speed !== 0 ? 7 : loaded ? 1.9 : 2.6;
    if (s.speed < want) s.speed = Math.min(want, s.speed + a * DT);
    else if (s.speed > want) s.speed = Math.max(want, s.speed - a * DT);
    const steerTo = inp.turn * 0.62;
    s.steer += clamp(steerTo - s.steer, -1.8 * DT, 1.8 * DT);
    // Rear-wheel steering is hidden from the driver: left is left. The turn rate follows the speed, so you must roll to turn.
    this.yawRate = (s.speed * Math.tan(s.steer)) / 1.9;
    s.yaw = wrap(s.yaw + this.yawRate * DT);
    const px = s.x;
    const py = s.y;
    s.x += Math.cos(s.yaw) * s.speed * DT;
    s.y += Math.sin(s.yaw) * s.speed * DT;

    // ---- mast
    const dz = inp.lift > 0 ? FORK.up * DT : inp.lift < 0 ? -FORK.down * DT : 0;
    const prevH = s.forkH;
    s.forkH = clamp(s.forkH + dz, 0, FORK.maxH);
    s.tilt = clamp(s.tilt + inp.tilt * 0.5 * DT, -0.12, 0.18);
    void prevH;

    // ---- the machine against the yard
    this.collide(px, py);

    // ---- pallets
    this.pallets(px, py);

    // ---- delivery
    for (const p of s.pallets) {
      if (p.carried || p.delivered) continue;
      for (const b of BAYS) {
        if (b.kind !== p.kind) continue;
        if (Math.abs(p.x - b.x) < BAY_HALF.x - 0.15 && Math.abs(p.y - b.y) < BAY_HALF.y - 0.1 && p.z < 0.05) {
          p.delivered = true;
          s.events.push(`${p.kind} delivered${p.damaged ? ' (damaged)' : ''}`);
        }
      }
    }
    if (s.pallets.every((p) => p.delivered) || s.time >= TIME_LIMIT) this.done = true;
  }

  private collide(px: number, py: number): void {
    const s = this.s;
    const c = Math.cos(s.yaw);
    const sn = Math.sin(s.yaw);
    const circles: Array<[number, number, number]> = [[-0.7, 0, 0.68], [0.1, 0, 0.68], [0.9, 0, 0.62], [FORK.tip - 0.35, 0, 0.3]];
    if (s.carrying >= 0) circles.push([FORK.carry, 0, 0.62]);
    let hit = false;
    const impact = Math.abs(s.speed);
    for (let pass = 0; pass < 3; pass++) {
      for (const [lx, ly, r] of circles) {
        let cx = s.x + c * lx - sn * ly;
        let cy = s.y + sn * lx + c * ly;
        let nx = 0;
        let ny = 0;
        // yard walls
        if (cx - r < YARD.x0) nx = YARD.x0 + r - cx;
        if (cx + r > YARD.x1) nx = YARD.x1 - r - cx;
        if (cy - r < YARD.y0) ny = YARD.y0 + r - cy;
        if (cy + r > YARD.y1) ny = YARD.y1 - r - cy;
        // the rack aisle: the body (not the forks) stays out of the rack frame
        if (lx < FORK.start && cy + r > RACK_FRONT) ny = Math.min(ny || 0, RACK_FRONT - r - cy);
        for (const o of OBSTACLES) {
          const qx = clamp(cx, o.x0, o.x1);
          const qy = clamp(cy, o.y0, o.y1);
          const dx = cx - qx;
          const dy = cy - qy;
          const d2 = dx * dx + dy * dy;
          if (d2 < r * r) {
            const d = Math.sqrt(d2) || 1e-6;
            nx += (dx / d) * (r - d);
            ny += (dy / d) * (r - d);
          }
        }
        if (nx || ny) {
          hit = true;
          s.x += nx;
          s.y += ny;
          cx += nx;
          cy += ny;
        }
      }
    }
    void px;
    void py;
    if (hit) {
      if (impact > 1.2 && this.cool <= 0) {
        this.mistake('crash');
        this.cool = 0.7;
      }
      s.speed *= -0.25;
    }
  }

  private pallets(px: number, py: number): void {
    const s = this.s;
    const c = Math.cos(s.yaw);
    const sn = Math.sin(s.yaw);
    const forkZ = s.forkH;

    // carried pallet follows the forks; spills when thrown about with the load up
    if (s.carrying >= 0) {
      const p = s.pallets[s.carrying];
      const lat = Math.abs(s.speed * this.yawRate);
      const nz = forkZ - 0.06;
      if (p.z > 0.9 && (Math.abs(s.speed) > 2.5 || lat > 2.0) && this.spillCool <= 0) {
        this.drop(p, 'load spilled');
      } else {
        p.x = s.x + c * FORK.carry;
        p.y = s.y + sn * FORK.carry;
        p.yaw = s.yaw;
        const below = supportBelow(p.x, p.y, p.z + 1e-6);
        if (nz <= below) this.release(p, below);
        else p.z = nz;
      }
    }

    // forks against pallets on the ground or racks
    const tipX = s.x + c * FORK.tip;
    const tipY = s.y + sn * FORK.tip;
    const midX = s.x + c * 1.7;
    const midY = s.y + sn * 1.7;
    for (const p of s.pallets) {
      if (p.carried) continue;
      const d = forkZ - p.z;
      const aligned = Math.abs(wrap(2 * (s.yaw - p.yaw))) < 0.7; // within ~20 degrees, either end
      const inside = (x: number, y: number) => {
        const dx = x - p.x;
        const dy = y - p.y;
        const pc = Math.cos(p.yaw);
        const ps = Math.sin(p.yaw);
        return Math.abs(dx * pc + dy * ps) < PALLET.len / 2 + 0.05 && Math.abs(-dx * ps + dy * pc) < PALLET.wid / 2;
      };
      const inGap = d >= -0.4 && d <= PALLET.gap;
      if (inside(tipX, tipY) || inside(midX, midY)) {
        if (!aligned || !inGap || p.z > forkZ + 1.2) {
          // stab: the forks hit the pallet
          s.x = px;
          s.y = py;
          if (Math.abs(s.speed) > 0.4 && this.cool <= 0) {
            if (!p.delivered) p.damaged = true;
            this.mistake(!inGap ? 'forks hit the pallet' : 'pallet knocked');
            this.cool = 0.7;
          }
          s.speed *= -0.2;
          continue;
        }
        // forks are in the gap: lift it once the forks press its deck
        if (d > 0.06 && d < PALLET.gap + 0.3 && s.carrying < 0 && !p.delivered && aligned && Math.hypot(midX - p.x, midY - p.y) < 0.75) {
          p.carried = true;
          s.carrying = p.id;
        }
      }
    }
  }

  private release(p: Pallet, z: number): void {
    const s = this.s;
    p.carried = false;
    s.carrying = -1;
    p.z = z;
    // Setting a load on top of another is a crush
    for (const o of s.pallets) {
      if (o === p || o.carried) continue;
      if (Math.hypot(o.x - p.x, o.y - p.y) < 0.95 && Math.abs(o.z - p.z) < 1.1) {
        p.damaged = true;
        o.damaged = true;
        this.mistake('load crushed another pallet');
        break;
      }
    }
  }

  private drop(p: Pallet, msg: string): void {
    const s = this.s;
    p.carried = false;
    s.carrying = -1;
    p.damaged = true;
    p.z = supportBelow(p.x, p.y, p.z);
    // it tumbles off the forks and lands ahead of them
    p.x += Math.cos(this.s.yaw) * 1.3;
    p.y += Math.sin(this.s.yaw) * 1.3;
    this.spillCool = 1.2;
    this.mistake(msg);
  }

  result(): JobResult {
    const s = this.s;
    let delivered = 0;
    let damaged = 0;
    for (const p of s.pallets) {
      if (p.delivered) {
        delivered++;
        if (p.damaged) damaged++;
      }
    }
    const complete = delivered === s.pallets.length;
    const timeBonus = complete ? Math.round((TIME_LIMIT - s.time) * 0.6) : 0;
    const score = Math.max(0, delivered * 100 - damaged * 50 - s.mistakes * 12 + timeBonus);
    return { score, pay: Math.min(400, Math.round(score * 0.5)), stats: { delivered, damaged, mistakes: s.mistakes, seconds: Math.round(s.time) }, complete };
  }
}

registerJob('forklift', (seed) => new ForkliftJob(seed));
