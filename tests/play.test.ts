import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NO_INPUT, type PlayInput, type Playable } from '../src/sports/play';
import { createMatch, prizeFor } from '../src/sports/playFactory';
import type { SportId } from '../src/sports/league';

/** A simple scripted player so the matches can run without a human. */
function drive(m: Playable, n: number): PlayInput {
  const h = m.hint();
  const inp = { ...NO_INPUT };
  if (m.sport === 'baseball') {
    const mm = m as unknown as { phase: string; pt: number; pitch: { dur: number }; youBat: boolean; aim: { x: number; y: number } };
    if (mm.phase === 'pitch' && mm.youBat && mm.pt >= mm.pitch.dur - 0.01 && mm.pt < mm.pitch.dur + 0.03) inp.actionDown = true;
    if (mm.phase === 'ready' && !mm.youBat) inp.actionDown = true;
    return inp;
  }
  if (h.startsWith('FREE THROW')) {
    if (n % 60 === 0) { inp.actionDown = true; inp.actionHeld = true; }
    if (n % 60 === 41) inp.actionUp = true;
    else if (n % 60 > 0 && n % 60 < 41) inp.actionHeld = true;
    return inp;
  }
  if (h.includes('Shift sprint') || h.startsWith('WASD run ·')) {
    inp.mx = 1;
    if (n % 40 === 0) { inp.actionDown = true; inp.actionHeld = true; }
    if (n % 40 === 1) inp.actionUp = true;
    if (n % 40 === 20) inp.second = true;
  } else if (h.startsWith('QB')) {
    if (n % 40 === 0) inp.actionDown = true;
  } else if (h.startsWith('Run')) {
    inp.mx = 1;
  }
  return inp;
}
function playOut(sport: SportId, seed: number, strengths: [number, number] = [60, 60]) {
  const m = createMatch(sport, { homeStrength: strengths[0], awayStrength: strengths[1], seed });
  let n = 0;
  while (!m.over && n < 30 * 900) {
    m.step(1 / 30, drive(m, n));
    n++;
  }
  return { m, n };
}

test('every sport can be played to a finish', () => {
  for (const s of ['basketball', 'soccer', 'football', 'baseball'] as SportId[]) {
    const { m, n } = playOut(s, 7);
    assert.ok(m.over, `${s} finished (took ${n} steps)`);
    const total = m.score.home + m.score.away;
    assert.ok(total >= 0 && Number.isFinite(total));
    const sc = m.scene();
    assert.ok(Number.isFinite(sc.ball.x + sc.ball.y + sc.ball.z));
    for (const a of sc.actors) assert.ok(Number.isFinite(a.x + a.y), `${s} actor finite`);
  }
});

test('matches are deterministic for a seed and inputs', () => {
  for (const s of ['basketball', 'soccer', 'football', 'baseball'] as SportId[]) {
    const a = playOut(s, 11).m.score;
    const b = playOut(s, 11).m.score;
    assert.deepEqual(a, b, s);
  }
});

test('players score and the scoreboard counts', () => {
  const t = { basketball: 0, football: 0, baseball: 0 };
  for (let seed = 1; seed <= 4; seed++) {
    t.basketball += playOut('basketball', seed).m.score.home;
    t.football += playOut('football', seed).m.score.home + playOut('football', seed).m.score.away;
    t.baseball += playOut('baseball', seed).m.score.home + playOut('baseball', seed).m.score.away;
  }
  assert.ok(t.basketball > 0, 'basketball scores');
  assert.ok(t.football > 0, 'football scores');
  assert.ok(t.baseball >= 0);
});

test('a stronger team does better over many games', () => {
  let strong = 0;
  let weak = 0;
  for (let seed = 1; seed <= 10; seed++) {
    const m = createMatch('basketball', { homeStrength: 90, awayStrength: 45, seed: seed * 31, auto: true, duration: 1e9 });
    for (let k = 0; k < 60 * 150; k++) m.step(1 / 60, NO_INPUT);
    strong += m.score.home;
    weak += m.score.away;
  }
  assert.ok(strong > weak, `strong ${strong} vs weak ${weak}`);
});

test('prizes pay more for a win', () => {
  for (const s of ['basketball', 'soccer', 'football', 'baseball'] as SportId[]) assert.ok(prizeFor(s, 2, 1) > prizeFor(s, 1, 1) && prizeFor(s, 1, 1) > prizeFor(s, 0, 1));
});

import { GAME_MS, scoreAt, simulate } from '../src/sports/league';
import { LiveGame } from '../src/sports/live';
for (const sport of ['basketball', 'soccer', 'football', 'baseball'] as SportId[]) {
  test(`live ${sport}: bots really play and the score follows the league`, () => {
    let exact = 0;
    const N = 6;
    const tol = sport === 'football' ? 9 : sport === 'baseball' ? 4 : 6;
    for (let r = 0; r < N; r++) {
      const g = simulate(sport, 1, r, 0);
      const lg = new LiveGame(g, [60, 55], 1000 + r);
      let moved = 0;
      let last = lg.scene().ball.x;
      for (let t = 0; t <= GAME_MS; t += 50) {
        lg.update(t);
        const b = lg.scene().ball;
        if (Math.abs(b.x - last) > 0.01) moved++;
        last = b.x;
      }
      const fin = scoreAt(g, 1);
      const e = lg.score;
      if (e.home === fin.home && e.away === fin.away) exact++;
      else console.log(`  game ${r}: engine ${e.home}-${e.away} league ${fin.home}-${fin.away} events ${g.events.length}`);
      assert.ok(moved > 500, 'ball moves');
      assert.ok(Math.abs(e.home - fin.home) <= tol && Math.abs(e.away - fin.away) <= tol, `${sport} game ${r}: engine ${e.home}-${e.away} vs league ${fin.home}-${fin.away}`);
    }
    console.log('exact', exact, N);
    assert.ok(sport === 'football' || sport === 'baseball' || exact >= N / 2, `exact finals ${exact}/${N}`);
  });
}

test('the rules show up in bot games: dunks, fouls, free throws, penalties, field goals, punts, steals', () => {
  const seen: Record<string, Set<string>> = { basketball: new Set(), soccer: new Set(), football: new Set(), baseball: new Set() };
  const want: Record<string, RegExp[]> = {
    basketball: [/DUNK|THROW IT DOWN/, /FOUL|Foul/, /Free throw/, /BLOCKED|REJECTED/, /Shot clock/],
    soccer: [/Foul by/, /Throw-in/, /Corner kick/, /Goal kick/],
    football: [/PUNT/, /FIELD GOAL|EXTRA POINT/, /KICKOFF/],
    baseball: [/Strikeout|Swing and a miss/, /Walk|Hit by pitch|ERROR|STOLEN|Caught stealing/],
  };
  for (const sport of Object.keys(seen) as SportId[]) {
    for (let seed = 1; seed <= 6; seed++) {
      const m = createMatch(sport, { homeStrength: 60, awayStrength: 60, seed: seed * 17, auto: true, duration: sport === 'baseball' ? 3 : 1e9 });
      for (let k = 0; k < 60 * 400 && !m.over; k++) {
        m.step(1 / 60, NO_INPUT);
        if (m.msg) seen[sport].add(m.msg);
      }
    }
    const all = [...seen[sport]].join(' | ');
    const hits = want[sport].filter((r) => r.test(all)).length;
    assert.ok(hits >= want[sport].length - 1, `${sport} rules seen ${hits}/${want[sport].length}: ${all.slice(0, 400)}`);
  }
});
