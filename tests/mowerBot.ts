// A scripted driver for the mowing job (tests only): it presses the same keys a person would.
import { MowerJob, LAWN } from '../src/jobs/mower';
import type { JobInput } from '../src/jobs/sim';

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export function mowBot(job: MowerJob): void {
  const wps: Array<[number, number]> = [];
  let k = 0;
  for (let y = LAWN.y0 + 1.6; y < LAWN.y1 - 0.8; y += 1.4, k++) {
    const a: [number, number] = [LAWN.x0 + 1.2, y];
    const b: [number, number] = [LAWN.x1 - 1.2, y];
    wps.push(...(k % 2 ? [b, a] : [a, b]));
  }
  let wi = 0;
  let spaceHeld = false;
  let tk = 0;
  while (!job.done && wi < wps.length) {
    const s = job.state();
    const [tx, ty] = wps[wi];
    const dx = tx - s.x;
    const dy = ty - s.y;
    const err = wrap(Math.atan2(dy, dx) - s.yaw);
    if (Math.hypot(dx, dy) < 0.9) {
      wi++;
      continue;
    }
    const inp: JobInput = { fwd: 0, turn: 0, lift: 0, tilt: 0, act: 0 };
    if (Math.abs(err) > 0.03) inp.turn = err > 0 ? 1 : -1;
    inp.fwd = Math.abs(err) > 0.9 ? 0 : 1;
    // blades: on over grass, off near anything that must not be mown
    const fx = s.x + Math.cos(s.yaw) * 1.6;
    const fy = s.y + Math.sin(s.yaw) * 1.6;
    const L = s.layout;
    const hazard = L.beds.some((c) => Math.hypot(fx - c.x, fy - c.y) < c.r + 1.2) || L.sprinklers.some((c) => Math.hypot(fx - c.x, fy - c.y) < 1.5) || (fx > L.pond.x0 - 1 && fx < L.pond.x1 + 1 && fy > L.pond.y0 - 1 && fy < L.pond.y1 + 1);
    const want = !hazard;
    if (want !== s.bladesOn && !spaceHeld) {
      inp.act = 1;
      spaceHeld = true;
    } else spaceHeld = false;
    tk++;
    job.step(inp);
    if (tk > 60 * 175) break;
  }
  while (!job.done) job.step({ fwd: 0, turn: 0, lift: 0, tilt: 0, act: 0 });
}
