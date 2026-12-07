import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ForkliftJob } from '../src/jobs/forklift';
import { Recorder, createJob, packInput, replay, unpackInput, encodeRuns, decodeRuns, NO_INPUT } from '../src/jobs/sim';
import { driveBot } from './forkliftBot';

test('inputs pack into a byte and back', () => {
  for (let v = 0; v < 243; v++) assert.equal(packInput(unpackInput(v)), v);
  const bytes = [5, 5, 5, 9, 9, 100, 100, 100, 100];
  assert.deepEqual(decodeRuns(encodeRuns(bytes), 100), bytes);
  assert.equal(decodeRuns([300, 1], 100), null);
  assert.equal(decodeRuns([1, 200], 100), null, 'longer than allowed');
});

test('an idle shift earns nothing and ends when the clock runs out', () => {
  const job = new ForkliftJob(1);
  while (!job.done) job.step(NO_INPUT);
  const r = job.result();
  assert.equal(r.score, 0);
  assert.equal(r.pay, 0);
  assert.equal(r.complete, false);
});

test('forks must be at the right height: driving into a pallet with the forks up is a mistake', () => {
  const job = new ForkliftJob(3);
  const p = job.state().pallets[0];
  // Face the first ground pallet with the forks raised and drive into it.
  const s = job.state();
  s.x = p.x - Math.cos(p.yaw) * 5;
  s.y = p.y - Math.sin(p.yaw) * 5;
  s.yaw = p.yaw;
  s.forkH = 1.0;
  for (let i = 0; i < 600; i++) job.step({ ...NO_INPUT, fwd: 1 });
  assert.ok(job.state().mistakes >= 1, 'stabbed or crashed');
  assert.ok(p.damaged || job.state().carrying < 0);
  assert.equal(job.state().carrying, -1, 'nothing was lifted');
});

test('the forks really lift a pallet and an unloaded machine can set it down', () => {
  const job = new ForkliftJob(3);
  const p = job.state().pallets[0];
  const s = job.state();
  s.x = p.x - Math.cos(p.yaw) * 4;
  s.y = p.y - Math.sin(p.yaw) * 4;
  s.yaw = p.yaw;
  s.forkH = 0.04;
  let guard = 0;
  while (s.carrying < 0 && guard++ < 1200) {
    const along = (s.x - p.x) * Math.cos(p.yaw) + (s.y - p.y) * Math.sin(p.yaw);
    job.step({ ...NO_INPUT, fwd: along < -1.8 ? 0.5 : 0, lift: along >= -1.8 ? 1 : 0 });
  }
  assert.equal(s.carrying, p.id, 'pallet is on the forks');
  const z0 = p.z;
  for (let i = 0; i < 90; i++) job.step({ ...NO_INPUT, lift: 1 });
  assert.ok(p.z > z0 + 0.5, 'it rose with the forks');
  for (let i = 0; i < 400; i++) job.step({ ...NO_INPUT, lift: -1 });
  assert.equal(s.carrying, -1, 'lowered onto the ground it is released');
  assert.equal(p.z, 0);
});

test('a raised load thrown about spills', () => {
  const job = new ForkliftJob(3);
  const p = job.state().pallets[0];
  const s = job.state();
  s.x = p.x - Math.cos(p.yaw) * 1.75;
  s.y = p.y - Math.sin(p.yaw) * 1.75;
  s.yaw = p.yaw;
  s.forkH = 0.04;
  for (let i = 0; i < 40 && s.carrying < 0; i++) job.step({ ...NO_INPUT, lift: 1 });
  assert.equal(s.carrying, p.id);
  for (let i = 0; i < 120; i++) job.step({ ...NO_INPUT, lift: 1 });
  s.x = 0;
  s.y = 6;
  for (let i = 0; i < 120 && s.carrying >= 0; i++) job.step({ ...NO_INPUT, fwd: 1, turn: 1 });
  assert.equal(s.carrying, -1, 'the load came off');
  assert.ok(p.damaged);
});

test('the bot (pressing only keys) delivers pallets, and a replay of its recording reproduces the result', () => {
  let best = 0;
  for (const seed of [1, 2, 3, 4]) {
    const job = new ForkliftJob(seed);
    const rec = new Recorder();
    const step = job.step.bind(job);
    job.step = (i) => {
      rec.push(i);
      step(i);
    };
    driveBot(job);
    const r = job.result();
    best = Math.max(best, r.stats.delivered);
    const again = replay('forklift', seed, rec.runs());
    assert.ok(again);
    assert.deepEqual(again!.result, r, `replay of seed ${seed} matches`);
    assert.ok(r.pay >= 0);
  }
  assert.ok(best >= 1, `the bot delivered ${best} pallets at best`);
});

test('the server-side replay rejects junk', () => {
  assert.equal(replay('nope', 1, []), null);
  assert.equal(replay('forklift', 1, [1, 2, 3]), null);
  assert.equal(replay('forklift', 1, [999, 1]), null);
  assert.ok(createJob('forklift', 7));
});

import { MowerJob } from '../src/jobs/mower';
import { mowBot } from './mowerBot';

test('mowing: blades off cuts nothing, the bot mows most of the lawn and the replay agrees', () => {
  const idle = new MowerJob(5);
  for (let i = 0; i < 300; i++) idle.step({ ...NO_INPUT, fwd: 1 });
  assert.equal(idle.state().cut, 0, 'driving with the blades off does not mow');
  const job = new MowerJob(5);
  const rec = new Recorder();
  const step = job.step.bind(job);
  job.step = (i) => {
    rec.push(i);
    step(i);
  };
  mowBot(job);
  const r = job.result();
  assert.ok(r.stats.mowed >= 40, `mowed ${r.stats.mowed}%`);
  const again = replay('mower', 5, rec.runs());
  assert.deepEqual(again!.result, r);
});

test('mowing: the flower bed, the pond and the trees are real obstacles', () => {
  const job = new MowerJob(5);
  const s = job.state();
  const bed = s.layout.beds[0];
  s.x = bed.x - 3;
  s.y = bed.y;
  s.yaw = 0;
  job.step({ ...NO_INPUT, act: 1 });
  for (let i = 0; i < 240; i++) job.step({ ...NO_INPUT, fwd: 1 });
  assert.ok(s.mistakes >= 1, 'mowing through the bed is a mistake');
  const pond = new MowerJob(5);
  const p = pond.state();
  p.x = (p.layout.pond.x0 + p.layout.pond.x1) / 2;
  p.y = p.layout.pond.y0 - 2.5;
  p.yaw = Math.PI / 2;
  for (let i = 0; i < 200; i++) pond.step({ ...NO_INPUT, fwd: 1 });
  assert.ok(p.mistakes >= 1, 'the pond is a mistake');
});
