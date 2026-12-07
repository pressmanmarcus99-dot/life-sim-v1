import { FIELD, HOOP, NO_INPUT, Rng, clamp, dirOf, dist, mkPl, seek, skill, steer, toActor, type Pl, type PlayInput, type PlayOpts, type Playable } from './play';
import type { SceneState } from './scene';

const F = FIELD.basketball;
type Flight = { kind: 'pass' | 'shot' | 'dunk' | 'block'; ft?: boolean; and1?: boolean; jumper?: number; t: number; dur: number; fx: number; fy: number; fz: number; tx: number; ty: number; tz: number; team: 0 | 1; target: number; made: boolean; pts: number };

/** 5-on-5. Space: hold to charge a shot, release near the top of the meter. E: pass (defence: swap to the nearest man). Space on defence: swipe for the ball. */
export class Basketball implements Playable {
  readonly sport = 'basketball' as const;
  score = { home: 0, away: 0 };
  over = false;
  msg = '';
  private msgT = 0;
  private clock: number;
  private pl: Pl[] = [];
  private rng: Rng;
  private sk: [number, number];
  private owner = -1;
  private flight: Flight | null = null;
  private ball = { x: 0, y: 0, z: 1 };
  private me = 2;
  private charge = 0;
  private charging = false;
  private poss: 0 | 1 = 0;
  private holdT = 0;
  private dead = 0; // seconds of dead ball (after a basket)
  private flashAt = -1e9;
  private t = 0;
  private lastFlash = '';
  private swipeCd = 0;
  private stealCd = 0;
  private ot = false;
  private otN = 0;
  private auto: boolean;
  private fate?: (side: 0 | 1) => number;
  private ft: { shooter: number; left: number; total: number; wait: number } | null = null;
  private sc = 14; // shot clock
  private scTeam: 0 | 1 = 0;
  private fouls: [number, number] = [0, 0];
  private intent: 'jump' | 'drive' | 'three' = 'jump';
  private planFor = -2;
  private wantFoul = false;
  private jz = 0;
  private jw = -1;

  constructor(o: PlayOpts) {
    this.rng = new Rng(o.seed);
    this.sk = [skill(o.homeStrength), skill(o.awayStrength)];
    this.auto = !!o.auto;
    this.fate = o.fate;
    this.clock = this.auto ? 1e9 : (o.duration ?? 150);
    this.reset(0);
  }

  private idx(team: 0 | 1, i: number): number {
    return team * 5 + i;
  }
  private hoopX(team: 0 | 1): number {
    return dirOf(team) * (F.hx - HOOP.inset);
  }

  private reset(inbound: 0 | 1): void {
    this.pl = [];
    for (const team of [0, 1] as const)
      for (let i = 0; i < 5; i++) {
        const d = dirOf(team);
        const off = [[-5, -3], [-5, 3], [-2, 0], [-8, -6], [-8, 6]][i];
        this.pl.push(mkPl(team, i, d * (off[0] - 2) * (team === inbound ? 1 : 0.5) - d * 4, off[1]));
      }
    this.poss = inbound;
    this.owner = this.idx(inbound, 2);
    this.flight = null;
    this.holdT = 0;
    this.me = this.auto ? -1 : inbound === 0 ? this.idx(0, 2) : this.nearestTeam(0, 0, 0);
    this.charging = false;
    this.dead = this.auto ? 0.3 : 0.6;
    this.sc = 14;
    this.scTeam = inbound;
    this.ft = null;
    this.planFor = -2;
  }

  private nearestTeam(team: 0 | 1, x: number, y: number): number {
    let best = this.idx(team, 0);
    let bd = 1e9;
    for (let i = 0; i < 5; i++) {
      const p = this.pl[this.idx(team, i)];
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bd) {
        bd = d;
        best = this.idx(team, i);
      }
    }
    return best;
  }

  private shotChance(shooter: Pl, quality: number): { p: number; pts: number } {
    const hx = this.hoopX(shooter.team);
    const dd = Math.hypot(shooter.x - hx, shooter.y);
    const pts = dd > 6.75 ? 3 : 2;
    let near = 9;
    for (let i = 0; i < 5; i++) near = Math.min(near, dist(shooter, this.pl[this.idx((1 - shooter.team) as 0 | 1, i)]));
    const contest = clamp((2.2 - near) / 1.6, 0, 1);
    const base = 0.78 - 0.045 * Math.max(0, dd - 1.5);
    const sk = this.sk[shooter.team] / this.sk[(1 - shooter.team) as 0 | 1];
    return { p: clamp(base * (0.45 + 0.55 * quality) * (1 - 0.4 * contest) * Math.pow(sk, 0.6), 0.03, 0.92), pts };
  }

  private due(team: 0 | 1): number {
    return this.fate ? this.fate(team) - (team === 0 ? this.score.home : this.score.away) : 99;
  }
  private addScore(team: 0 | 1, pts: number): void {
    if (team === 0) this.score.home += pts;
    else this.score.away += pts;
  }

  private shoot(who: number, quality: number, dunkIntent = false): void {
    const s = this.pl[who];
    const team = s.team;
    const other = (1 - team) as 0 | 1;
    const hx = this.hoopX(team);
    const dd = Math.hypot(s.x - hx, s.y);
    const { p, pts } = this.shotChance(s, quality);
    let near = 9;
    for (let i = 0; i < 5; i++) near = Math.min(near, dist(s, this.pl[this.idx(other, i)]));
    const contest = clamp((2.2 - near) / 1.6, 0, 1);
    const owed = this.due(team);
    const dunk = dunkIntent && dd < 3.1;
    const ptsNow = dunk ? 2 : pts;
    // A defender can block a contested shot (never one the league says is going in).
    const blockable = this.fate ? owed < ptsNow : true;
    if (blockable && contest > 0.55 && this.rng.next() < 0.1 * (dunk ? 0.6 : 1) * this.sk[other] / this.sk[team]) {
      this.flight = { kind: 'block', t: 0, dur: 0.4, fx: s.x, fy: s.y, fz: 2.4, tx: s.x + dirOf(other) * 1.6, ty: s.y + (this.rng.next() - 0.5) * 2, tz: 0.5, team, target: -1, made: false, pts: 0 };
      this.owner = -1;
      this.charging = false;
      this.flash(dunk ? 'REJECTED at the rim!' : 'BLOCKED!');
      return;
    }
    // A foul on the shooter.
    const foulP = clamp(0.03 + 0.22 * contest, 0, 0.3);
    const foul = this.wantFoul || (this.fate ? owed === 1 || (owed <= 0 && this.rng.next() < foulP) : this.rng.next() < foulP);
    this.wantFoul = false;
    const wouldMake = this.fate ? owed >= ptsNow : this.rng.next() < (dunk ? clamp((0.5 + 0.4 * quality) * (1 - 0.5 * contest) * Math.pow(this.sk[team] / this.sk[other], 0.9), 0.08, 0.93) : p);
    if (foul && !wouldMake) {
      this.callFoul(other, who, ptsNow);
      return;
    }
    this.flight = dunk
      ? { kind: 'dunk', jumper: who, t: 0, dur: 0.6, fx: s.x, fy: s.y, fz: 2.2, tx: hx - dirOf(team) * 0.35, ty: 0, tz: HOOP.z, team, target: -1, made: wouldMake, pts: 2, and1: foul }
      : { kind: 'shot', jumper: who, t: 0, dur: clamp(0.55 + dd * 0.05, 0.7, 1.15), fx: s.x, fy: s.y, fz: 2.0, tx: hx, ty: 0, tz: HOOP.z, team, target: -1, made: wouldMake, pts: ptsNow, and1: foul };
    if (dunk) this.flash(wouldMake ? 'DUNK!' : 'Dunk attempt...');
    this.owner = -1;
    this.charging = false;
  }

  /** The defending team `by` fouls `victim`: shooting foul = free throws; otherwise side-out (or free throws once in the bonus). */
  private callFoul(by: 0 | 1, victim: number, shotPts: number): void {
    this.fouls[by]++;
    const team = this.pl[victim].team;
    const bonus = this.fouls[by] > 5;
    this.flight = null;
    this.charging = false;
    if (shotPts > 0 || bonus) {
      this.flash(shotPts > 0 ? `FOUL on ${by === 0 ? 'you' : 'them'}: ${shotPts} free throws` : 'Foul: in the bonus, free throws');
      this.startFt(victim, shotPts > 0 ? shotPts : 2);
    } else {
      this.flash(`Foul on ${by === 0 ? 'you' : 'them'}: side-out`);
      this.reset(team);
      this.dead = 1.0;
    }
  }

  private startFt(shooter: number, n: number): void {
    const team = this.pl[shooter].team;
    this.ft = { shooter, left: n, total: n, wait: this.auto ? 0.7 : 1.3 };
    this.owner = shooter;
    this.poss = team;
    this.flight = null;
    this.charge = 0;
    this.charging = false;
    if (!this.auto) this.me = team === 0 ? shooter : this.me;
  }

  private ftSpots(team: 0 | 1, i: number, shooter: number): [number, number] {
    const hx = this.hoopX(team);
    const d = dirOf(team);
    if (this.idx(team, i) === shooter) return [hx - d * 4.6, 0];
    const slots: [number, number][] = [[-3.4, -2.2], [-3.4, 2.2], [-5.6, -2.2], [-5.6, 2.2], [-8, 0]];
    const k = i % 5;
    return [hx + d * (slots[k][0] + 4.6 - 4.6), slots[k][1]];
  }

  private ftShoot(q: number): void {
    const f = this.ft!;
    const s = this.pl[f.shooter];
    const team = s.team;
    const hx = this.hoopX(team);
    const p = clamp(0.5 + 0.38 * q * Math.pow(this.sk[team] / this.sk[(1 - team) as 0 | 1], 0.5), 0.25, 0.92);
    const made = this.fate ? this.due(team) >= 1 : this.rng.next() < p;
    this.flight = { kind: 'shot', ft: true, t: 0, dur: 0.85, fx: s.x, fy: s.y, fz: 1.9, tx: hx, ty: 0, tz: HOOP.z, team, target: -1, made, pts: 1 };
    this.charging = false;
    this.charge = 0;
  }

  private pass(from: number, to: number): void {
    const a = this.pl[from];
    const b = this.pl[to];
    const dur = clamp(dist(a, b) / 14, 0.25, 0.8);
    this.flight = { kind: 'pass', t: 0, dur, fx: a.x, fy: a.y, fz: 1.2, tx: b.x + b.vx * dur * 0.6, ty: b.y + b.vy * dur * 0.6, tz: 1.1, team: a.team, target: to, made: false, pts: 0 };
    this.owner = -1;
    // Interception: a defender on the lane.
    let best = 0;
    for (let i = 0; i < 5; i++) {
      const d = this.pl[this.idx((1 - a.team) as 0 | 1, i)];
      const px = (a.x + b.x) / 2;
      const py = (a.y + b.y) / 2;
      const near = Math.hypot(d.x - px, d.y - py);
      if (near < 1.8) best = Math.max(best, (1.8 - near) / 1.8);
    }
    if (this.rng.next() < best * 0.28 * this.sk[(1 - a.team) as 0 | 1] / this.sk[a.team]) {
      const thief = this.nearestTeam((1 - a.team) as 0 | 1, (a.x + b.x) / 2, (a.y + b.y) / 2);
      this.flight.target = thief;
      const t = this.pl[thief];
      this.flight.tx = t.x;
      this.flight.ty = t.y;
    }
  }

  private flash(text: string): void {
    this.msg = text;
    this.msgT = 2.6;
    this.lastFlash = text;
    this.flashAt = this.t;
  }

  step(dt: number, inp: PlayInput = NO_INPUT): void {
    if (this.over) return;
    this.t += dt;
    this.msgT -= dt;
    if (this.msgT < 0) this.msg = '';
    this.swipeCd -= dt;
    this.stealCd -= dt;
    if (this.dead > 0) {
      this.dead -= dt;
      for (const p of this.pl) {
        p.run = 0;
      }
      this.moveBall();
      return;
    }
    this.clock -= dt;
    if (this.clock <= 0) {
      if (this.score.home === this.score.away && this.otN < 3) {
        this.otN++;
        this.clock = 30;
        this.ot = true;
        this.flash('OVERTIME!');
      } else {
        this.over = true;
        this.flash(this.score.home > this.score.away ? 'FINAL: you win!' : this.score.home < this.score.away ? 'FINAL: you lose' : 'FINAL: tie');
        return;
      }
    }
    if (this.ft) {
      this.stepFt(dt, inp);
      this.advanceFlight(dt);
      this.moveBall();
      return;
    }
    if (!this.flight && this.owner >= 0) {
      const ot = this.pl[this.owner].team;
      if (ot !== this.scTeam) {
        this.scTeam = ot;
        this.sc = 14;
      }
      this.sc -= dt;
      if (this.sc <= 0) {
        this.flash('Shot clock violation');
        this.reset((1 - ot) as 0 | 1);
        return;
      }
    }
    if (!this.auto) this.control(dt, inp);
    this.bots(dt);
    this.advanceFlight(dt);
    this.moveBall();
  }

  private stepFt(dt: number, inp: PlayInput): void {
    const f = this.ft!;
    const team = this.pl[f.shooter].team;
    for (const p of this.pl) {
      const [tx, ty] = this.ftSpots(p.team, p.i, f.shooter);
      // The shooting team lines the lane at the shooter's end; the other team lines up on the opposite side of it.
      const mine = p.team === team;
      const hx = this.hoopX(team);
      const d = dirOf(team);
      const px = mine ? (p.i === this.pl[f.shooter].i ? tx : tx) : hx - d * (2.2 + (p.i % 3) * 1.2);
      const py = mine ? ty : (p.i % 2 ? 1.9 : -1.9) * (1 + (p.i % 3) * 0.2);
      if (p.team === team && p.i === this.pl[f.shooter].i) seek(p, tx, ty, 6, dt);
      else seek(p, px, py, 6, dt);
    }
    this.pl[f.shooter].face = dirOf(team) > 0 ? 0 : Math.PI;
    if (this.flight) return;
    f.wait -= dt;
    this.owner = f.shooter;
    if (f.wait < -8) {
      this.ftShoot(0.3);
      return;
    }
    if (!this.auto && this.me === f.shooter) {
      if (inp.actionDown && f.wait <= 0) this.charging = true;
      if (this.charging && inp.actionHeld) this.charge = Math.min(1.2, this.charge + dt / 0.85);
      if (this.charging && inp.actionUp) this.ftShoot(clamp(1 - Math.abs(this.charge - 0.8) / 0.8, 0, 1));
    } else if (f.wait <= 0) this.ftShoot(0.5 + this.rng.next() * 0.5);
    if (!this.flight && f.wait < -8) this.ftShoot(0.3); // walked away from the keyboard
  }

  private control(dt: number, inp: PlayInput): void {
    const me = this.pl[this.me];
    const hasBall = this.owner === this.me;
    const spd = inp.sprint ? 7.2 : 5.0;
    steer(me, inp.mx, inp.my, hasBall && inp.sprint ? 6.2 : spd, dt, F);
    if (hasBall) {
      if (inp.actionDown) this.charging = true;
      if (this.charging && inp.actionHeld) this.charge = Math.min(1.2, this.charge + dt / 0.85);
      if (this.charging && inp.actionUp) {
        const q = clamp(1 - Math.abs(this.charge - 0.8) / 0.8, 0, 1);
        this.charge = 0;
        this.shoot(this.me, inp.sprint ? Math.max(q, 0.6) : q, inp.sprint);
      }
      if (inp.second) {
        // Pass to the teammate best in line with where you are heading (or the one closest to the basket).
        let best = -1;
        let bs = -1e9;
        const dx = inp.mx || dirOf(0);
        const dy = inp.my;
        for (let i = 0; i < 5; i++) {
          const k = this.idx(0, i);
          if (k === this.me) continue;
          const o = this.pl[k];
          const vx = o.x - me.x;
          const vy = o.y - me.y;
          const sc = (vx * dx + vy * dy) / (Math.hypot(vx, vy) + 0.1) * 6 - Math.hypot(vx, vy) * 0.08;
          if (sc > bs) {
            bs = sc;
            best = k;
          }
        }
        if (best >= 0) this.pass(this.me, best);
      }
    } else {
      this.charge = 0;
      this.charging = false;
      if (this.owner >= 0 && this.pl[this.owner].team === 1) {
        if (inp.actionDown && this.swipeCd <= 0) {
          this.swipeCd = 0.8;
          if (dist(me, this.pl[this.owner]) < 1.7) {
            if (this.rng.next() < 0.5 * this.sk[0] / this.sk[1]) {
              this.owner = this.me;
              this.poss = 0;
              this.flash('Stolen!');
            } else if (this.rng.next() < 0.28) this.callFoul(0, this.owner, 0);
          }
        }
        if (inp.second || inp.cycle) this.me = this.nearestTeam(0, this.pl[this.owner].x, this.pl[this.owner].y);
      } else if (inp.second || inp.cycle) this.me = this.nearestTeam(0, this.ball.x, this.ball.y);
    }
  }

  private bots(dt: number): void {
    const held = this.owner >= 0 ? this.pl[this.owner] : null;
    if (held) this.poss = held.team;
    // The league says the other side is owed points: the side with the ball (owed nothing) turns it over.
    if (this.fate && held && this.owner !== this.me && this.due(held.team) <= 0 && this.due((1 - held.team) as 0 | 1) > 0 && this.holdT > 1.2 && this.dead <= 0 && !this.flight) {
      const other = (1 - held.team) as 0 | 1;
      const thief = this.nearestTeam(other, held.x, held.y);
      this.owner = thief;
      this.poss = other;
      this.holdT = 0;
      this.planFor = -2;
      this.flash('Turnover!');
    }
    for (const p of this.pl) {
      const k = this.idx(p.team, p.i);
      if (k === this.me) continue;
      if (this.flight?.kind === 'dunk' && this.flight.jumper === k) continue;
      const sk = this.sk[p.team];
      const sp = (4.1 + sk * 0.7) * (this.fate && this.due(this.poss) > 1 ? 1.35 : 1);
      const atk = this.poss;
      const d = dirOf(atk);
      const hx = this.hoopX(atk);
      if (p.team === atk) {
        if (k === this.owner) {
          this.holdT += dt;
          if (this.planFor !== k) {
            this.planFor = k;
            this.planShot(p);
          }
          const dh = Math.hypot(p.x - hx, p.y);
          const gx = this.intent === 'three' ? hx - d * 7.7 : this.intent === 'drive' ? hx - d * 1.5 : hx - d * 5.5;
          const gy = this.intent === 'drive' ? p.y * 0.3 : p.y * 0.7;
          seek(p, gx, gy, this.intent === 'drive' ? sp * 1.15 : sp, dt);
          const hot = this.fate ? this.due(atk) > 0 : false;
          const thr = hot ? 0.6 + this.rng.next() * 0.5 : 1.3 + this.rng.next() * 1.2;
          const arrived = Math.hypot(p.x - gx, p.y - gy) < 1.3;
          if (this.holdT > thr && this.dead <= 0 && (arrived || this.holdT > thr + 2.5 || this.sc < 2.2)) {
            const open = this.openMate(p);
            const pass = !hot && this.rng.next() < 0.28 && open && this.sc > 4;
            if (pass) this.pass(k, open);
            else if (this.intent === 'drive' && dh < 3.1) this.shoot(k, this.rng.next() < 0.6 ? 0.9 : 0.1, this.rng.next() < 0.6);
            else this.shoot(k, clamp(0.6 + this.rng.next() * 0.4 * sk, 0, 1));
            this.holdT = 0;
          }
        } else {
          const spot = [[-6, -4.5], [-6, 4.5], [-2.5, 0], [-9.5, -1.5], [-9.5, 1.5]][p.i];
          seek(p, hx + d * spot[0] + Math.sin(this.t * 0.8 + p.i) * 0.8, spot[1] + Math.cos(this.t * 0.7 + p.i) * 0.8, sp * 0.9, dt);
        }
      } else {
        // Man-to-man: stay between your man and the basket.
        const mark = this.pl[this.idx(atk, p.i)];
        const ownHoop = this.hoopX(p.team);
        const toBall = held && mark === held ? 0.9 : 1.6;
        const dx = ownHoop - mark.x;
        const dy = -mark.y;
        const l = Math.hypot(dx, dy) || 1;
        seek(p, mark.x + (dx / l) * toBall, mark.y + (dy / l) * toBall, sp * 0.95, dt);
        // Dunkers are airborne: leave them alone.
        // Steal attempts on the ball handler.
        if (held && mark === held && this.stealCd <= 0 && dist(p, held) < 1.1 && this.owner !== this.me) {
          this.stealCd = 0.9;
          if (this.rng.next() < 0.1 * sk / this.sk[atk] && k !== this.me) {
            this.owner = k;
            this.poss = p.team;
            this.holdT = 0;
            this.flash('Turnover!');
            if (p.team === 1 && !this.auto) this.me = this.nearestTeam(0, p.x, p.y);
          } else if (this.rng.next() < 0.14 && this.owner >= 0) this.callFoul(p.team, this.owner, 0);
        }
      }
    }
  }

  private planShot(p: Pl): void {
    const r = this.rng.next();
    const owed = this.due(p.team);
    this.wantFoul = false;
    if (this.fate) {
      if (owed >= 3) this.intent = r < 0.5 ? 'three' : 'drive';
      else if (owed === 2) this.intent = r < 0.6 ? 'drive' : 'jump';
      else if (owed === 1) {
        this.intent = 'drive';
        this.wantFoul = true;
      } else this.intent = r < 0.35 ? 'three' : r < 0.65 ? 'drive' : 'jump';
    } else this.intent = r < 0.25 ? 'three' : r < 0.5 ? 'drive' : 'jump';
  }

  private openMate(p: Pl): number {
    let best = 0;
    let bd = -1;
    for (let i = 0; i < 5; i++) {
      const k = this.idx(p.team, i);
      if (k === this.idx(p.team, p.i)) continue;
      const o = this.pl[k];
      let near = 9;
      for (let j = 0; j < 5; j++) near = Math.min(near, dist(o, this.pl[this.idx((1 - p.team) as 0 | 1, j)]));
      const score = near + this.rng.next() * 1.5 - Math.abs(Math.hypot(o.x - this.hoopX(p.team), o.y)) * 0.08;
      if (score > bd) {
        bd = score;
        best = k;
      }
    }
    return best;
  }

  private advanceFlight(dt: number): void {
    const f = this.flight;
    if (!f) return;
    f.t += dt;
    const u = clamp(f.t / f.dur, 0, 1);
    this.jz = 0;
    this.jw = -1;
    if (f.kind === 'dunk' && f.jumper !== undefined) {
      const j = this.pl[f.jumper];
      const e = u < 0.85 ? u / 0.85 : 1;
      j.x = f.fx + (f.tx - f.fx) * e;
      j.y = f.fy + (f.ty - f.fy) * e;
      j.face = Math.atan2(f.ty - f.fy, f.tx - f.fx);
      j.run = 1;
      this.jz = Math.sin(Math.PI * Math.min(1, u * 1.1)) * 1.3;
      this.jw = f.jumper;
      this.ball = u < 0.8 ? { x: j.x + Math.cos(j.face) * 0.3, y: j.y, z: 1.5 + this.jz } : { x: f.tx, y: f.ty, z: HOOP.z + (1 - (u - 0.8) / 0.2) * 0.5 };
    } else {
      this.ball = { x: f.fx + (f.tx - f.fx) * u, y: f.fy + (f.ty - f.fy) * u, z: f.fz + (f.tz - f.fz) * u + Math.sin(Math.PI * u) * (f.kind === 'shot' ? 2.4 : f.kind === 'block' ? 1.2 : 0.4) };
    }
    if (u < 1) return;
    this.flight = null;
    this.jz = 0;
    this.jw = -1;
    if (f.kind === 'pass') {
      this.owner = f.target;
      this.holdT = 0;
      this.poss = this.pl[f.target].team;
      if (this.pl[f.target].team !== f.team) this.flash('Intercepted!');
      if (this.pl[f.target].team === 0 && !this.auto) this.me = f.target;
      return;
    }
    if (f.kind === 'block') {
      const other = (1 - f.team) as 0 | 1;
      this.owner = this.nearestTeam(other, f.tx, f.ty);
      this.poss = other;
      this.holdT = 0;
      this.planFor = -2;
      if (!this.auto) this.me = other === 0 ? this.owner : this.nearestTeam(0, this.pl[this.owner].x, this.pl[this.owner].y);
      return;
    }
    if (f.ft && this.ft) {
      const ft = this.ft;
      ft.left--;
      if (f.made) {
        this.addScore(f.team, 1);
        this.flash(`Free throw good (${ft.total - ft.left}/${ft.total})`);
      } else this.flash(`Free throw misses (${ft.total - ft.left}/${ft.total})`);
      if (ft.left > 0) {
        ft.wait = this.auto ? 0.5 : 1.0;
        this.owner = ft.shooter;
        return;
      }
      this.ft = null;
      if (f.made) {
        this.reset((1 - f.team) as 0 | 1);
        this.dead = this.auto ? 0.6 : 1.2;
        return;
      }
    } else if (f.made) {
      this.addScore(f.team, f.pts);
      this.flash(f.kind === 'dunk' ? `${f.team === 0 ? 'You' : 'They'} THROW IT DOWN! +${f.pts}` : `${f.team === 0 ? 'You score' : 'They score'} ${f.pts}!${f.pts === 3 ? ' From downtown!' : ''}`);
      if (f.and1 && f.jumper !== undefined) {
        this.fouls[(1 - f.team) as 0 | 1]++;
        this.flash('AND ONE!');
        this.startFt(f.jumper, 1);
        return;
      }
      this.reset((1 - f.team) as 0 | 1);
      this.dead = this.auto ? 0.7 : 1.4;
      return;
    }
    // A miss: someone gets the rebound (the side the league says is owed points is favoured).
    let best = -1;
    let bs = -1e9;
    for (let k = 0; k < 10; k++) {
      const p = this.pl[k];
      const sc = -dist(p, { x: f.tx, y: f.ty }) + this.rng.next() * 3 + (p.team === f.team ? 0 : 0.8) + (this.fate && this.due(p.team) > 0 ? 2.2 : 0);
      if (sc > bs) {
        bs = sc;
        best = k;
      }
    }
    this.owner = best;
    this.poss = this.pl[best].team;
    this.holdT = 0;
    this.planFor = -2;
    this.flash(f.kind === 'dunk' ? 'Rim rattles out!' : 'Rebound!');
    if (!this.auto) this.me = this.pl[best].team === 0 ? best : this.nearestTeam(0, this.pl[best].x, this.pl[best].y);
  }

  private moveBall(): void {
    if (this.flight) return;
    if (this.owner >= 0) {
      const p = this.pl[this.owner];
      const bob = Math.abs(Math.sin(this.t * 8)) * 0.6;
      this.ball = { x: p.x + Math.cos(p.face) * 0.4, y: p.y + Math.sin(p.face) * 0.4, z: this.charging ? 2.0 + this.charge : 0.4 + bob };
    }
  }

  you(): number {
    return this.auto ? -1 : this.me;
  }
  label(): string {
    const c = Math.max(0, Math.ceil(this.clock));
    return `${this.ot ? 'OT ' : ''}${Math.floor(c / 60)}:${String(c % 60).padStart(2, '0')} · shot clock ${Math.max(0, Math.ceil(this.sc))}`;
  }
  hint(): string {
    if (this.ft) return this.me === this.ft.shooter ? `FREE THROW ${this.ft.total - this.ft.left + 1}/${this.ft.total}: hold Space, release near the top of the meter${this.charging ? ` [${'█'.repeat(Math.round(this.charge * 10))}${'░'.repeat(Math.max(0, 10 - Math.round(this.charge * 10)))}]` : ''}` : 'Free throws...';
    if (this.owner === this.me) return `WASD move · Shift sprint · hold Space then release at the top of the meter to shoot${this.charging ? ` [${'█'.repeat(Math.round(this.charge * 10))}${'░'.repeat(Math.max(0, 10 - Math.round(this.charge * 10)))}]` : ''} · E pass · Shift+Space near the rim = DUNK`;
    if (this.owner >= 0 && this.pl[this.owner].team === 1) return 'Defence: WASD chase · Space swipe at the ball · E switch player';
    return 'WASD move · E switch to the nearest player';
  }
  cam(): null {
    return null;
  }
  scene(): SceneState {
    const actors = this.pl.map((p, k) => ({ ...toActor(p), z: k === this.jw ? this.jz : 0 }));
    const age = (this.t - this.flashAt) * 1000;
    return { sport: 'basketball', actors, ball: { ...this.ball }, flash: this.msg ? this.lastFlash : '', flashAge: age, side: this.poss };
  }
}
