// A league game played for real: the sport's own engine runs with bots on both teams (no human), and the shared league
// result decides how many points each side is allowed to score at any moment, so everyone sees the same score and
// the same game, but the play on screen is the engine's, not a script.
import { GAME_MS, scoreAt, type Game } from './league';
import type { SceneState } from './scene';
import { NO_INPUT, type Playable } from './play';
import { createMatch } from './playFactory';

export class LiveGame {
  readonly engine: Playable;
  private t = 0;
  constructor(readonly game: Game, strengths: [number, number], seed: number, private names: [string, string] = ['Home', 'Away']) {
    this.engine = createMatch(game.sport, {
      homeStrength: strengths[0],
      awayStrength: strengths[1],
      seed,
      auto: true,
      clock: () => Math.min(1, this.t / GAME_MS),
      duration: 1e9,
      fate: (side) => {
        const s = scoreAt(this.game, Math.min(1, this.t / GAME_MS));
        return side === 0 ? s.home : s.away;
      },
    });
  }
  get time(): number {
    return this.t;
  }
  /** Advance to `tMs` into the game, in fixed 1/60 s steps so every viewer sees the same game. */
  update(tMs: number): void {
    const target = Math.min(tMs, GAME_MS);
    let guard = 0;
    while (this.t + 1000 / 60 <= target && guard++ < 12000) {
      this.t += 1000 / 60;
      this.engine.step(1 / 60, NO_INPUT);
    }
  }
  scene(): SceneState {
    const sc = this.engine.scene();
    if (sc.flash) sc.flash = sc.flash.replace(/\b[Yy]ou\b/g, (this.names[0] || 'Home')).replace(/\b[Tt]hey\b|\bthem\b/g, (this.names[1] || 'Away'));
    return sc;
  }
  get score(): { home: number; away: number } {
    return this.engine.score;
  }
}
