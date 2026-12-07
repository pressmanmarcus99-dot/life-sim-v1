// A scripted driver for the forklift job (used by tests): it only presses the same keys a person would.
import { ForkliftJob, BAYS, type Pallet } from '../src/jobs/forklift';
import type { JobInput } from '../src/jobs/sim';

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Drive the job to the end with the bot. Returns the recorded input bytes too. */
export function driveBot(job: ForkliftJob, maxSeconds = 150): void {
  const keys: JobInput = { fwd: 0, turn: 0, lift: 0, tilt: 0, act: 0 };
  let stage: 'to' | 'line' | 'insert' | 'lift' | 'haul' | 'place' | 'back' = 'to';
  let target: Pallet | null = null;
  let axis = 0;
  let wait = 0;
  let z0 = 0;
  let left = false;
  const pickNext = (): Pallet | null => {
    const s = job.state();
    const c = s.pallets.filter((p) => !p.delivered && !p.carried);
    c.sort((a, b) => Math.hypot(a.x - s.x, a.y - s.y) - Math.hypot(b.x - s.x, b.y - s.y));
    return c[0] ?? null;
  };
  let rev = false;
  const goto = (tx: number, ty: number, speed: number, reverseOk = false): number => {
    const s = job.state();
    const dx = tx - s.x;
    const dy = ty - s.y;
    let err = wrap(Math.atan2(dy, dx) - s.yaw);
    let dir = 1;
    if (reverseOk) {
      // some hysteresis so it does not flip between forwards and backwards at the boundary
      if (rev ? Math.abs(err) > 1.2 : Math.abs(err) > 2.0) rev = true;
      else rev = false;
      if (rev) {
        dir = -1;
        err = wrap(err + Math.PI);
      }
    } else rev = false;
    keys.turn = clamp(err * 3, -1, 1) * dir;
    keys.fwd = Math.abs(err) > 1.0 ? (dir * 0.4 > 0 ? 1 : -1) * speed : dir * speed;
    return Math.hypot(dx, dy);
  };
  const forkTo = (h: number) => {
    const s = job.state();
    keys.lift = Math.abs(s.forkH - h) < 0.02 ? 0 : s.forkH < h ? 1 : -1;
    return Math.abs(s.forkH - h) < 0.04;
  };
  // Keys are on or off: the bot "pulses" them to get partial throttle and steering, like a person tapping.
  let tk = 0;
  const pwm = (ch: 'fwd' | 'turn', v: number): number => {
    // bursts of 24 ticks: duty = |v|
    const on = ((tk + (ch === 'turn' ? 12 : 0)) % 24) / 24 < Math.abs(v);
    return on ? Math.sign(v) : 0;
  };
  for (let i = 0; i < maxSeconds * 60 && !job.done; i++) {
    const s = job.state();
    keys.fwd = 0;
    keys.turn = 0;
    keys.lift = 0;
    if (!target && stage === 'to') {
      target = pickNext();
      if (!target) break;
      // approach from the side of the pallet that faces us; racks are entered from the south
      z0 = target.z;
      left = false;
      axis = target.z > 0 ? Math.PI / 2 : Math.abs(wrap(s.yaw - target.yaw)) < Math.PI / 2 ? target.yaw : target.yaw + Math.PI;
      if (target.z === 0) {
        const f1 = Math.hypot(target.x - Math.cos(target.yaw) * 4 - s.x, target.y - Math.sin(target.yaw) * 4 - s.y);
        const f2 = Math.hypot(target.x + Math.cos(target.yaw) * 4 - s.x, target.y + Math.sin(target.yaw) * 4 - s.y);
        axis = f1 <= f2 ? target.yaw : target.yaw + Math.PI;
      }
    }
    if ((stage === 'to' || stage === 'line') && target) {
      forkTo(z0 + 0.04);
      const along = (s.x - target.x) * Math.cos(axis) + (s.y - target.y) * Math.sin(axis);
      const lat = -(s.x - target.x) * Math.sin(axis) + (s.y - target.y) * Math.cos(axis);
      const yerr = Math.abs(wrap(s.yaw - axis));
      if (stage === 'to') {
        // get onto the runway: far enough back, roughly lined up
        const d = goto(target.x - Math.cos(axis) * 7.5, target.y - Math.sin(axis) * 7.5, 1, true);
        if (d < 1.2 || (along < -5 && Math.abs(lat) < 1.5 && yerr < 0.6)) stage = 'line';
      } else {
        const L = clamp(3 + Math.abs(lat) * 1.5, 3, 6);
        const aim = Math.min(along + L, -1.75);
        goto(target.x + Math.cos(axis) * aim - Math.sin(axis) * 0, target.y + Math.sin(axis) * aim, along < -3.5 ? 0.7 : 0.35);
        // aim for the axis line itself
        if (along > -2.4 && (Math.abs(lat) > 0.5 || yerr > 0.3)) stage = 'to';
        if (along > -3.8 && Math.abs(lat) < 0.3 && yerr < 0.14) stage = 'insert';
        if (along > -1.0) stage = 'to';
      }
    } else if (stage === 'insert' && target) {
      forkTo(z0 + 0.04);
      const along = (s.x - target.x) * Math.cos(axis) + (s.y - target.y) * Math.sin(axis);
      const lat = -(s.x - target.x) * Math.sin(axis) + (s.y - target.y) * Math.cos(axis);
      keys.turn = clamp(-lat * 2 + wrap(axis - s.yaw) * 3, -1, 1);
      keys.fwd = 0.5;
      if (along >= -1.78) stage = 'lift';
    } else if (stage === 'lift' && target) {
      keys.lift = 1;
      if (s.carrying === target.id && s.forkH > z0 + 0.45) stage = 'haul';
      if (s.carrying < 0 && s.forkH > z0 + 0.7) stage = 'to';
    } else if (stage === 'haul' && target) {
      keys.lift = s.forkH < 0.45 ? 1 : s.forkH > 0.55 ? -1 : 0;
      if (z0 > 0 && !left) {
        // back out of the rack first
        keys.fwd = -0.5;
        if (s.y < 10.5) left = true;
      } else {
        const b = BAYS.find((x) => x.kind === target!.kind)!;
        const tx = b.x - 1.75;
        const lat = s.y - b.y;
        // line up on the bay's row, then roll in
        if (s.x < tx - 5 || Math.abs(lat) > 0.5) {
          const ax = Math.abs(lat) > 0.5 && s.x > tx - 6 ? s.x - 2 : tx - 5;
          goto(tx - 5, b.y, 0.8, true);
          void ax;
        } else {
          goto(tx, b.y, 0.5);
        }
        if (s.x >= tx - 0.1 && Math.abs(lat) < 0.5) stage = 'place';
      }
    } else if (stage === 'place' && target) {
      keys.lift = -1;
      keys.fwd = 0;
      if (s.carrying < 0) stage = 'back';
    } else if (stage === 'back' && target) {
      keys.fwd = -0.7;
      if (s.x < 14.2 || target.delivered === false) {
        if (s.x < 14.6) {
          target = null;
          stage = 'to';
        }
      }
    }
    if (process.env.BOTDBG && i % 120 === 0) console.log('stage', stage, target?.kind, target?.id, 'axis', axis.toFixed(2), keys.fwd, keys.turn);
    tk++;
    job.step({ ...keys, fwd: pwm('fwd', keys.fwd), turn: pwm('turn', keys.turn) });
  }
}
