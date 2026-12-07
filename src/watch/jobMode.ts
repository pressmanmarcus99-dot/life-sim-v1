// Inside a workplace: you drive the machine yourself. The sim in src/jobs does the physics and the rules; this file
// draws it, turns your keys into the per-tick input (and records it), and asks the world server to verify and pay.
import type { Game } from '../game/game';
import { MeshBuilder, hex } from '../engine/mesh';
import type { GpuMesh } from '../engine/renderer';
import { mat4Identity, mat4Multiply, mat4RotationZ, mat4Translation } from '../engine/mat4';
import type { Pose } from './avatars';
import { DT, Recorder, createJob, type JobInput, type JobResult, type JobSim } from '../jobs/sim';
import { BAYS, BAY_HALF, OBSTACLES, PALLET, RACK_CELLS, RACK_LEVEL, YARD, type ForkState, type PalletKind } from '../jobs/forklift';
import { type MowerState } from '../jobs/mower';
import { MowerView } from './jobMower';

export interface JobViewCtx {
  game: Game;
  avatarMesh(color: number, pose: Pose, id: number): GpuMesh;
  avatarId(): number;
}

export interface JobCtx {
  game: Game;
  avatarMesh(color: number, pose: Pose, id: number): GpuMesh;
  hud: HTMLElement;
  /** Ask the world to start a shift; null when there is no world (practice, unpaid). */
  begin(job: string): boolean;
  finish(job: string, runs: number[]): boolean;
  avatarId(): number;
}

const KIND_COLOR: Record<PalletKind, number> = { steel: 0x8fa0b3, brick: 0xb5502f, lumber: 0xc9a46a };
type Phase = 'idle' | 'wait' | 'play' | 'submit' | 'debrief';

export class JobClient {
  active = false;
  phase: Phase = 'idle';
  private sim: JobSim<ForkState> | null = null;
  private rec = new Recorder();
  private acc = 0;
  private t = 0;
  private practice = false;
  private debrief: { result: JobResult; paid: number; capped: boolean; best: number; runs: number; error?: string } | null = null;
  private jobId = 'forklift';
  private cam = { x: 0, y: -8, z: 5, yaw: 0 };
  private meshes: { world: GpuMesh; body: GpuMesh; fork: GpuMesh; pallets: Map<string, GpuMesh> } | null = null;
  private hudKey = '';
  private mowerView = new MowerView();
  private prevSpace = false;

  constructor(private readonly ctx: JobCtx) {}

  enter(job = 'forklift'): void {
    this.jobId = job;
    this.active = true;
    this.ctx.hud.classList.remove('hidden');
    this.start();
  }

  leave(): void {
    this.active = false;
    this.phase = 'idle';
    this.sim = null;
    this.ctx.hud.classList.add('hidden');
  }

  /** Begin a (new) shift: the server picks the layout (seed) and the game starts when it answers. */
  start(): void {
    this.sim = null;
    this.debrief = null;
    this.hudKey = '';
    this.practice = false;
    if (this.ctx.begin(this.jobId)) this.phase = 'wait';
    else {
      this.practice = true;
      this.onGo(this.jobId, (Date.now() & 0x7fffffff) | 0);
    }
  }

  /** The server accepted the shift. */
  onGo(job: string, seed: number): void {
    if (!this.active || job !== this.jobId) return;
    this.sim = createJob(job, seed) as JobSim<ForkState> | null;
    this.rec = new Recorder();
    this.acc = 0;
    this.cam = { x: 0, y: -9, z: 5, yaw: 0 };
    this.phase = this.sim ? 'play' : 'idle';
  }

  /** The server's verdict on a finished shift. */
  onDone(m: { ok: boolean; error?: string; result?: JobResult; paid?: number; capped?: boolean; best?: number; runs?: number }): void {
    if (!this.active) return;
    const local = this.sim?.result();
    this.debrief = { result: m.result ?? local ?? { score: 0, pay: 0, stats: {}, complete: false }, paid: m.paid ?? 0, capped: !!m.capped, best: m.best ?? 0, runs: m.runs ?? 0, error: m.ok ? undefined : m.error };
    this.phase = 'debrief';
    this.hudKey = '';
  }

  /** For tests and the debug overlay. */
  snapshot(): { x: number; y: number; yaw: number; forkH: number; time: number; mistakes: number; delivered: number } | null {
    const s = this.sim?.state();
    return s ? { x: s.x, y: s.y, yaw: s.yaw, forkH: s.forkH ?? 0, time: s.time, mistakes: s.mistakes, delivered: s.pallets ? s.pallets.filter((p) => p.delivered).length : 0 } : null;
  }

  onKey(code: string): boolean {
    if (this.phase === 'debrief' && (code === 'Enter' || code === 'KeyR')) {
      this.start();
      return true;
    }
    return false;
  }

  update(dt: number, keys: ReadonlySet<string>): void {
    this.t += dt;
    if (this.phase !== 'play' || !this.sim) return;
    this.acc += Math.min(dt, 0.1);
    const d = (c: string) => keys.has(c);
    const inp: JobInput = this.jobId === 'mower' ? this.mowerView.input(d, this.prevSpace) : {
      fwd: (d('KeyW') || d('ArrowUp') ? 1 : 0) - (d('KeyS') || d('ArrowDown') ? 1 : 0),
      turn: (d('KeyA') || d('ArrowLeft') ? 1 : 0) - (d('KeyD') || d('ArrowRight') ? 1 : 0),
      lift: (d('KeyR') || d('PageUp') || d('Space') ? 1 : 0) - (d('KeyF') || d('PageDown') || d('ShiftLeft') ? 1 : 0),
      tilt: 0,
      act: 0,
    };
    while (this.acc >= DT && !this.sim.done) {
      this.acc -= DT;
      this.rec.push(inp);
      this.sim.step(inp);
    }
    if (this.sim.done) {
      this.phase = 'submit';
      const sent = !this.practice && this.ctx.finish(this.jobId, this.rec.runs());
      if (!sent) this.onDone({ ok: true, result: this.sim.result(), paid: 0 });
    }
  }

  // ------------------------------------------------------------------ drawing
  private build(): NonNullable<JobClient['meshes']> {
    const r = this.ctx.game.renderer;
    const w = new MeshBuilder();
    const { x0, y0, x1, y1 } = YARD;
    w.box((x0 + x1) / 2, (y0 + y1) / 2, -0.05, x1 - x0 + 2, y1 - y0 + 2, 0.1, hex(0x7d8086)); // concrete
    w.box(-60, 0, -0.2, 90, 90, 0.2, hex(0x5e9a52));
    // painted lane lines
    for (let x = -20; x <= 20; x += 4) w.box(x, -14.2, 0.01, 2, 0.15, 0.02, hex(0xf2c230));
    // perimeter fence
    for (let x = x0; x <= x1; x += 2) for (const y of [y0, y1]) w.box(x, y, 0.9, 0.12, 0.12, 1.8, hex(0x444a52));
    for (let y = y0; y <= y1; y += 2) for (const x of [x0, x1]) w.box(x, y, 0.9, 0.12, 0.12, 1.8, hex(0x444a52));
    w.box((x0 + x1) / 2, y0, 1.6, x1 - x0, 0.06, 0.1, hex(0x444a52));
    w.box((x0 + x1) / 2, y1, 1.6, x1 - x0, 0.06, 0.1, hex(0x444a52));
    w.box(x0, 0, 1.6, 0.06, y1 - y0, 0.1, hex(0x444a52));
    w.box(x1, 0, 1.6, 0.06, y1 - y0, 0.1, hex(0x444a52));
    // containers, cabin and mixer
    const cols = [0xb5392d, 0x2d6fb5, 0x3a8f5a, 0xd49b2a, 0x7a4fb0];
    OBSTACLES.forEach((o, i) => {
      const c = hex(cols[i % cols.length]);
      w.box((o.x0 + o.x1) / 2, (o.y0 + o.y1) / 2, o.h / 2, o.x1 - o.x0, o.y1 - o.y0, o.h, c);
      for (let k = 0; k < 4; k++) w.box((o.x0 + o.x1) / 2, o.y0 - 0.02, o.h / 2, 0.08, 0.05, o.h * 0.9, hex(0x00000)); // door ribs
    });
    // racks: uprights between the cells, beams at each level
    const ry0 = RACK_CELLS[0].y - 1.0;
    const ry1 = RACK_CELLS[0].y + 1.0;
    for (let i = 0; i <= RACK_CELLS.length; i++) {
      const x = i === 0 ? RACK_CELLS[0].x - 3 : RACK_CELLS[i - 1].x + 3;
      for (const y of [ry0, ry1]) w.box(x, y, 2.2, 0.14, 0.14, 4.4, hex(0x1f4fa8));
    }
    const rx0 = RACK_CELLS[0].x - 3;
    const rx1 = RACK_CELLS[RACK_CELLS.length - 1].x + 3;
    for (const lv of [RACK_LEVEL, RACK_LEVEL * 2, RACK_LEVEL * 3]) for (const y of [ry0, ry1]) w.box((rx0 + rx1) / 2, y, lv - 0.07, rx1 - rx0, 0.1, 0.14, hex(0xe0662a));
    // delivery bays: painted squares with a sign of the material
    for (const b of BAYS) {
      const c = hex(KIND_COLOR[b.kind]);
      w.box(b.x, b.y, 0.02, BAY_HALF.x * 2, BAY_HALF.y * 2, 0.04, hex(0xf4efe0));
      w.box(b.x, b.y, 0.04, BAY_HALF.x * 2 - 0.3, BAY_HALF.y * 2 - 0.3, 0.04, c);
      w.box(b.x + 2.1, b.y, 1.0, 0.1, 1.6, 2, hex(0x333333));
      w.box(b.x + 2.05, b.y, 1.6, 0.05, 1.3, 0.7, c);
    }
    // the build site behind the bays: a slab and a steel frame
    w.box(20.6, 0, 0.05, 1.6, 26, 0.1, hex(0xbdb7a8));
    const wb = new MeshBuilder();
    const body = new MeshBuilder();
    // --- forklift body (x forward, origin at the middle)
    body.box(-0.35, 0, 0.55, 1.8, 1.2, 0.7, hex(0xf2a310)); // chassis
    body.box(-0.95, 0, 0.95, 0.7, 1.2, 0.8, hex(0x30343b)); // counterweight
    body.box(-0.3, 0, 1.05, 1.0, 1.0, 0.1, hex(0x30343b)); // seat plate
    body.box(-0.2, 0, 1.3, 0.5, 0.5, 0.45, hex(0x3a3f47)); // seat back
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) body.box(-0.3 + sx * 0.5, sy * 0.52, 1.75, 0.08, 0.08, 1.4, hex(0x30343b)); // cab posts
    body.box(-0.3, 0, 2.5, 1.2, 1.3, 0.08, hex(0x30343b)); // roof
    for (const sy of [-1, 1]) {
      body.box(0.55, sy * 0.66, 0.35, 0.6, 0.2, 0.6, hex(0x1b1d21)); // front wheels
      body.box(-1.0, sy * 0.58, 0.28, 0.45, 0.2, 0.45, hex(0x1b1d21)); // rear wheels
      body.box(1.05, sy * 0.3, 1.9, 0.12, 0.12, 3.6, hex(0x555b66)); // mast
    }
    body.box(1.05, 0, 3.7, 0.12, 0.8, 0.12, hex(0x555b66));
    body.box(0.2, 0, 0.1, 1.5, 0.9, 0.1, hex(0x30343b));
    const fork = new MeshBuilder();
    fork.box(1.2, 0, 0.5, 0.1, 1.0, 1.0, hex(0x30343b)); // backrest
    fork.box(1.15, 0, 0.1, 0.14, 1.0, 0.18, hex(0x555b66)); // carriage bar
    for (const sy of [-1, 1]) fork.box(1.7, sy * 0.3, 0.03, 1.2, 0.12, 0.06, hex(0x8a9099)); // the forks
    void wb;
    return { world: r.createMesh(w.build()), body: r.createMesh(body.build()), fork: r.createMesh(fork.build()), pallets: new Map() };
  }

  private palletMesh(kind: PalletKind, damaged: boolean): GpuMesh {
    const m = this.meshes!;
    const key = `${kind}:${damaged ? 1 : 0}`;
    let g = m.pallets.get(key);
    if (g) return g;
    const b = new MeshBuilder();
    const wood = hex(damaged ? 0x5a4a38 : 0xb08a58);
    const L = PALLET.len;
    const W = PALLET.wid;
    for (const x of [-L / 2 + 0.07, 0, L / 2 - 0.07]) b.box(x, 0, 0.07, 0.14, W, 0.14, wood); // runners with openings
    for (let i = 0; i < 4; i++) b.box(0, -W / 2 + 0.1 + i * ((W - 0.2) / 3), 0.16, L, 0.18, 0.04, wood);
    const c = hex(damaged ? 0x6b6b6b : KIND_COLOR[kind]);
    if (kind === 'steel') for (let i = 0; i < 3; i++) b.box(0, 0, 0.3 + i * 0.22, L - 0.1, W - 0.1, 0.18, i % 2 ? c : hex(damaged ? 0x555555 : 0xa4b3c4));
    else if (kind === 'brick') for (let i = 0; i < 4; i++) b.box(0, 0, 0.27 + i * 0.16, L - 0.05, W - 0.05, 0.15, i % 2 ? c : hex(damaged ? 0x777777 : 0xc4623c));
    else for (let i = 0; i < 3; i++) b.box(0, 0, 0.3 + i * 0.2, L - 0.05, W - 0.05, 0.19, i % 2 ? c : hex(damaged ? 0x6a5a40 : 0xdcb87a));
    b.box(0, 0, PALLET.h + 0.02, L - 0.05, 0.05, 0.02, hex(0xf2f2f2)); // strap
    g = this.ctx.game.renderer.createMesh(b.build());
    m.pallets.set(key, g);
    return g;
  }

  render(dt: number): void {
    const g = this.ctx.game;
    const r = g.renderer;
    if (this.jobId === 'mower') {
      const ms = this.sim?.state() as unknown as MowerState | undefined;
      if (ms) {
        this.mowerView.render(this.ctx, ms, dt, this.t);
        this.drawMowerHud(ms);
      }
      return;
    }
    if (!this.meshes) this.meshes = this.build();
    const s = this.sim?.state() ?? ({ x: 0, y: -2.5, yaw: 0, forkH: 0, pallets: [], carrying: -1, speed: 0, steer: 0, tilt: 0, time: 0, mistakes: 0, events: [], lastMistake: -99 } as ForkState);
    // chase camera, a little above and behind, smoothed
    const back = 7.5 + Math.abs(s.speed) * 0.3;
    const k = 1 - Math.pow(0.01, dt);
    let dyaw = s.yaw - this.cam.yaw;
    dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
    this.cam.yaw += dyaw * k;
    const ex = s.x - Math.cos(this.cam.yaw) * back;
    const ey = s.y - Math.sin(this.cam.yaw) * back;
    const eye: [number, number, number] = [Math.max(-30, Math.min(30, ex)), Math.max(-22, Math.min(22, ey)), 5.2 + s.forkH * 0.3];
    g.beginView(eye, [s.x + Math.cos(s.yaw) * 2, s.y + Math.sin(s.yaw) * 2, 1.2 + s.forkH * 0.4], 60, 0.3);
    g.drawSky(eye);
    const m = this.meshes;
    r.draw(m.world, mat4Identity(), { doubleSided: true });
    const base = mat4Multiply(mat4Translation(s.x, s.y, 0), mat4RotationZ(s.yaw));
    r.draw(m.body, base, { spec: 0.2 });
    r.draw(m.fork, mat4Multiply(base, mat4Translation(0, 0, s.forkH)), { spec: 0.2 });
    r.draw(this.ctx.avatarMesh(0x2d6fb5, 'sit', this.ctx.avatarId()), mat4Multiply(base, mat4Translation(-0.25, 0, 0.55)), { spec: 0.1 });
    for (const p of s.pallets) r.draw(this.palletMesh(p.kind, p.damaged), mat4Multiply(mat4Translation(p.x, p.y, p.z), mat4RotationZ(p.yaw)), { spec: 0.05 });
    // delivered pallets stack into the building going up behind the bays
    const delivered = s.pallets.filter((p) => p.delivered).length;
    void delivered;
    this.drawHud(s);
  }

  private drawMowerHud(s: MowerState): void {
    const left = Math.max(0, (this.sim?.limit ?? 170) - s.time);
    const pct = s.total ? Math.round((s.cut / s.total) * 100) : 0;
    let html = '';
    if (this.phase === 'wait' || this.phase === 'submit') html = `<div class="jb-mid">${this.phase === 'wait' ? 'The client is showing you the lawn…' : 'The client is inspecting the lawn…'}</div>`;
    else if (this.phase === 'debrief' && this.debrief) {
      const d = this.debrief;
      const st = d.result.stats;
      html = `<div class="jb-card"><h2>${d.result.complete ? 'Lawn done!' : 'Time is up'}</h2>
        <div>Lawn mowed: <b>${st.mowed ?? 0}%</b> · Mistakes: <b>${st.mistakes ?? 0}</b> · Score: <b>${d.result.score}</b></div>
        <div class="jb-pay">${this.practice ? 'Practice job: not paid (no connection).' : d.error ? d.error : d.paid > 0 ? `Pay: <b>$${d.paid}</b>${d.capped ? ' (hourly limit reached)' : ''}` : 'No pay this time.'}</div>
        ${d.runs ? `<div>Jobs worked: ${d.runs} · Best score: ${d.best}</div>` : ''}
        <div class="jb-help">Enter: another lawn · Esc: leave</div></div>`;
    } else {
      const bad = s.time - s.lastMistake < 1.5 ? `<div class="jb-bad">${s.events[s.events.length - 1] ?? ''}!</div>` : '';
      html = `<div class="jb-top"><span>⏱ <b>${Math.ceil(left)}s</b></span><span>Mowed <b>${pct}%</b></span><span>Mistakes <b>${s.mistakes}</b></span><span>Blades <b>${s.bladesOn ? 'ON' : 'off'}</b></span></div>${bad}
        <div class="jb-brief">Mow every strip of lawn. Switch the blades on with Space, off again over flower beds and sprinklers. Keep out of the pond.</div>
        <div class="jb-help">W/S drive · A/D turn · Space blades · Esc leave</div>`;
    }
    if (html !== this.hudKey) {
      this.hudKey = html;
      this.ctx.hud.innerHTML = html;
    }
  }

  private drawHud(s: ForkState): void {
    const left = Math.max(0, (this.sim?.limit ?? 150) - s.time);
    const delivered = s.pallets.filter((p) => p.delivered).length;
    let html = '';
    const lastBad = s.time - s.lastMistake < 1.5 ? `<div class="jb-bad">${s.events[s.events.length - 1] ?? ''}!</div>` : '';
    if (this.phase === 'wait' || this.phase === 'submit') html = `<div class="jb-mid">${this.phase === 'wait' ? 'The foreman is giving you a shift…' : 'The foreman is checking the yard…'}</div>`;
    else if (this.phase === 'debrief' && this.debrief) {
      const d = this.debrief;
      const st = d.result.stats;
      html = `<div class="jb-card"><h2>${d.result.complete ? 'Yard cleared!' : 'Shift over'}</h2>
        <div>Pallets delivered: <b>${st.delivered ?? 0}/6</b>${st.damaged ? ` (${st.damaged} damaged)` : ''}</div>
        <div>Mistakes: <b>${st.mistakes ?? 0}</b> · Score: <b>${d.result.score}</b></div>
        <div class="jb-pay">${this.practice ? 'Practice shift: not paid (no connection to the foreman).' : d.error ? d.error : d.paid > 0 ? `Pay: <b>$${d.paid}</b>${d.capped ? ' (hourly limit reached)' : ''}` : 'No pay this time.'}</div>
        ${d.runs ? `<div>Shifts worked: ${d.runs} · Best score: ${d.best}</div>` : ''}
        <div class="jb-help">Enter: another shift · Esc: leave the site</div></div>`;
    } else {
      html = `<div class="jb-top"><span>⏱ <b>${Math.ceil(left)}s</b></span><span>Delivered <b>${delivered}/6</b></span><span>Mistakes <b>${s.mistakes}</b></span><span>Fork <b>${s.forkH.toFixed(1)}m</b></span></div>${lastBad}
        <div class="jb-brief">Put each pallet in its bay: <i style="color:#8fa0b3">steel</i> · <i style="color:#b5502f">brick</i> · <i style="color:#c9a46a">lumber</i>. Forks low to slide in, then lift. Slow down with a raised load.</div>
        <div class="jb-help">W/S drive · A/D steer · R lift · F lower · Esc leave</div>`;
    }
    if (html !== this.hudKey) {
      this.hudKey = html;
      this.ctx.hud.innerHTML = html;
    }
  }
}

export const JOB_CSS = `
#w-job{position:absolute;inset:0;pointer-events:none;font:600 13px/1.3 system-ui,sans-serif;color:#fff}
#w-job.hidden{display:none}
#w-job .jb-top{position:absolute;left:50%;top:12px;transform:translateX(-50%);display:flex;gap:18px;background:#000c;border-radius:12px;padding:8px 18px;font-size:15px}
#w-job .jb-top b{font-size:20px;font-variant-numeric:tabular-nums}
#w-job .jb-bad{position:absolute;left:50%;top:64px;transform:translateX(-50%);background:#b3261ecc;border-radius:10px;padding:6px 16px;font-size:18px;text-transform:uppercase}
#w-job .jb-brief{position:absolute;left:14px;top:12px;max-width:260px;background:#000a;border-radius:8px;padding:6px 10px;font-weight:500;font-size:12px}
#w-job .jb-help{position:absolute;left:50%;bottom:10px;transform:translateX(-50%);background:#0008;border-radius:8px;padding:5px 12px;font-size:12px;font-weight:500}
#w-job .jb-mid{position:absolute;left:50%;top:40%;transform:translateX(-50%);background:#000c;border-radius:12px;padding:12px 24px;font-size:18px}
#w-job .jb-card{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);background:#000d;border-radius:16px;padding:20px 30px;font-size:15px;text-align:center;min-width:300px}
#w-job .jb-card h2{margin:0 0 10px;font-size:24px}
#w-job .jb-card div{margin:4px 0}
#w-job .jb-card .jb-pay{margin:12px 0;font-size:18px;color:#8fe38f}
#w-job .jb-card .jb-help{position:static;transform:none;margin-top:12px;background:none}
`;
