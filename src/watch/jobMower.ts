// Drawing and key mapping for the lawn-mowing job (the rules and physics are in src/jobs/mower.ts).
import { MeshBuilder, hex } from '../engine/mesh';
import type { GpuMesh } from '../engine/renderer';
import { mat4Identity, mat4Multiply, mat4RotationZ, mat4Translation } from '../engine/mat4';
import type { JobInput } from '../jobs/sim';
import { CELL, COLS, DECK, LAWN, ROWS, type MowerState } from '../jobs/mower';
import type { JobViewCtx } from './jobMode';

export class MowerView {
  private world: GpuMesh | null = null;
  private body: GpuMesh | null = null;
  private blades: GpuMesh | null = null;
  private tall: GpuMesh | null = null;
  private tallVersion = -1;
  private tallAt = -1;
  private cam = { yaw: 0 };

  input(d: (c: string) => boolean, prevSpace: boolean): JobInput {
    return {
      fwd: (d('KeyW') || d('ArrowUp') ? 1 : 0) - (d('KeyS') || d('ArrowDown') ? 1 : 0),
      turn: (d('KeyA') || d('ArrowLeft') ? 1 : 0) - (d('KeyD') || d('ArrowRight') ? 1 : 0),
      lift: 0,
      tilt: 0,
      act: d('Space') ? 1 : 0,
    };
    void prevSpace;
  }

  private build(c: JobViewCtx, s: MowerState): void {
    const r = c.game.renderer;
    const w = new MeshBuilder();
    w.box(0, 0, -0.3, 160, 160, 0.6, hex(0x6d8f5a)); // the wider estate
    const cx = (LAWN.x0 + LAWN.x1) / 2;
    const cy = (LAWN.y0 + LAWN.y1) / 2;
    // mown lawn (light/dark stripes)
    for (let i = 0; i < COLS; i += 2) w.box(LAWN.x0 + i + 1, cy, 0.0, 2 * CELL, ROWS * CELL, 0.06, i % 4 === 0 ? hex(0x7fc45a) : hex(0x73b552));
    // fence and the house behind
    for (let x = LAWN.x0; x <= LAWN.x1; x += 2) for (const y of [LAWN.y0, LAWN.y1]) w.box(x, y, 0.6, 0.12, 0.12, 1.2, hex(0xe9e4d6));
    for (let y = LAWN.y0; y <= LAWN.y1; y += 2) for (const x of [LAWN.x0, LAWN.x1]) w.box(x, y, 0.6, 0.12, 0.12, 1.2, hex(0xe9e4d6));
    w.box(cx, LAWN.y1 + 1, 1.0, LAWN.x1 - LAWN.x0, 0.08, 0.1, hex(0xe9e4d6));
    w.box(cx, LAWN.y1 + 9, 3, 22, 10, 6, hex(0xd9c7a8));
    w.box(cx, LAWN.y1 + 9, 7, 24, 11, 0.8, hex(0x8a3b2b));
    const l = s.layout;
    for (const b of l.beds) {
      w.cylinderZ(b.x, b.y, 0, b.r, 0.25, 14, hex(0x6b4a2f));
      for (let k = 0; k < 14; k++) {
        const a = k * 1.7;
        const rr = b.r * 0.75 * Math.sqrt((k + 1) / 14);
        w.box(b.x + Math.cos(a) * rr, b.y + Math.sin(a) * rr, 0.45, 0.22, 0.22, 0.4, hex(k % 3 ? 0xe84a7a : k % 2 ? 0xf2c230 : 0xffffff));
      }
    }
    for (const t of l.trees) {
      w.cylinderZ(t.x, t.y, 0, 0.3, 2.2, 8, hex(0x6b4a2f));
      w.ellipsoid([t.x, t.y, 3.4], 1.8, 1.8, 1.5, 10, 8, () => hex(0x2f7a3a));
    }
    for (const q of l.sprinklers) w.cylinderZ(q.x, q.y, 0, 0.12, 0.35, 8, hex(0x3a6fd8));
    const p = l.pond;
    w.box((p.x0 + p.x1) / 2, (p.y0 + p.y1) / 2, 0.02, p.x1 - p.x0, p.y1 - p.y0, 0.08, hex(0x3a8fd8));
    w.box((p.x0 + p.x1) / 2, (p.y0 + p.y1) / 2, 0.0, p.x1 - p.x0 + 0.5, p.y1 - p.y0 + 0.5, 0.06, hex(0x9a9a9a));
    this.world = r.createMesh(w.build());
    const b = new MeshBuilder();
    b.box(-0.2, 0, 0.55, 1.4, 0.9, 0.5, hex(0xd0321f)); // engine hood
    b.box(-0.6, 0, 0.95, 0.5, 0.7, 0.5, hex(0x333333)); // seat
    for (const sy of [-1, 1]) {
      b.box(-0.55, sy * 0.55, 0.38, 0.6, 0.18, 0.6, hex(0x1b1d21)); // rear wheels
      b.box(0.5, sy * 0.45, 0.14, 0.24, 0.12, 0.24, hex(0x1b1d21)); // front casters
      b.box(-0.2, sy * 0.28, 1.25, 0.05, 0.05, 0.7, hex(0x777777)); // levers
    }
    b.box(0.85, 0, 0.18, 0.9, DECK, 0.22, hex(0xa82515)); // the deck
    this.body = r.createMesh(b.build());
    const bl = new MeshBuilder();
    bl.box(0.85, 0, 0.3, 0.7, DECK - 0.1, 0.05, hex(0xffe14a));
    this.blades = r.createMesh(bl.build());
  }

  private tallMesh(c: JobViewCtx, s: MowerState): GpuMesh {
    const b = new MeshBuilder();
    for (let j = 0; j < ROWS; j++)
      for (let i = 0; i < COLS; i++) {
        if (!s.grass[j * COLS + i]) continue;
        const shade = (i + j) % 2 ? 0x3e8f3a : 0x469a3f;
        b.box(LAWN.x0 + (i + 0.5) * CELL, LAWN.y0 + (j + 0.5) * CELL, 0.2, CELL * 0.98, CELL * 0.98, 0.34, hex(shade));
      }
    return c.game.renderer.createMesh(b.build());
  }

  render(c: JobViewCtx, s: MowerState, dt: number, t: number): void {
    const g = c.game;
    const r = g.renderer;
    if (!this.world) this.build(c, s);
    if (this.tallVersion !== s.version || !this.tall) {
      this.tallVersion = s.version;
      this.tall = this.tallMesh(c, s);
      this.tallAt = t;
    }
    let dyaw = s.yaw - this.cam.yaw;
    dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
    this.cam.yaw += dyaw * (1 - Math.pow(0.05, dt));
    const eye: [number, number, number] = [s.x - Math.cos(this.cam.yaw) * 6.5, s.y - Math.sin(this.cam.yaw) * 6.5, 7.5];
    g.beginView(eye, [s.x + Math.cos(s.yaw) * 2, s.y + Math.sin(s.yaw) * 2, 0.4], 62, 0.3);
    g.drawSky(eye);
    r.draw(this.world!, mat4Identity(), { doubleSided: true });
    r.draw(this.tall!, mat4Identity(), {});
    const base = mat4Multiply(mat4Translation(s.x, s.y, 0), mat4RotationZ(s.yaw));
    r.draw(this.body!, base, { spec: 0.25 });
    if (s.bladesOn) r.draw(this.blades!, mat4Multiply(base, mat4RotationZ(0)), {});
    r.draw(c.avatarMesh(0x2d6fb5, 'sit', c.avatarId()), mat4Multiply(base, mat4Translation(-0.55, 0, 0.6)), { spec: 0.1 });
    void this.tallAt;
  }
}
