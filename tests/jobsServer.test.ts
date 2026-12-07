import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Social } from '../src/server/social';
import { ForkliftJob } from '../src/jobs/forklift';
import { Recorder } from '../src/jobs/sim';
import { driveBot } from './forkliftBot';

const mk = () => {
  let t = 1_000_000_000;
  const out: Array<{ id: number; m: Record<string, any> }> = [];
  const s = new Social((id, m) => out.push({ id, m: m as Record<string, any> }), undefined, () => t, () => 7.5 / 0x7fffffff);
  s.connect(1, 'A');
  s.hello(1, 'A', 'cid-aaaaaa');
  return { s, out, adv: (ms: number) => (t += ms) };
};
const last = (out: Array<{ m: Record<string, any> }>, type: string) => [...out].reverse().find((o) => o.m.type === type)?.m;

/** Record a shift played by the bot on the seed the server gave. */
function play(seed: number): number[] {
  const job = new ForkliftJob(seed);
  const rec = new Recorder();
  const step = job.step.bind(job);
  job.step = (i) => {
    rec.push(i);
    step(i);
  };
  driveBot(job);
  return rec.runs();
}

test('a finished shift is replayed by the server and paid from the server result into earnings', () => {
  const { s, out, adv } = mk();
  let paidOnce = false;
  for (let k = 0; k < 2 && !paidOnce; k++) {
    s.jobStart(1, 'forklift');
    const go = last(out, 'jobGo')!;
    assert.ok(go && go.job === 'forklift');
    const runs = play(go.seed);
    adv(160_000);
    s.jobFinish(1, 'forklift', runs);
    const done = last(out, 'jobDone')!;
    assert.equal(done.ok, true);
    assert.equal(done.paid, Math.min(done.result.pay, done.paid));
    if (done.paid > 0) {
      paidOnce = true;
      assert.equal(last(out, 'payout')!.amount, done.paid);
      assert.ok(done.runs >= 1 && done.best > 0);
    }
  }
  assert.ok(paidOnce, 'the bot earned pay on a seed the bot can finish cleanly');
});

test('the server refuses a shift recorded faster than real time, a second finish, junk and unknown jobs', () => {
  const { s, out, adv } = mk();
  s.jobStart(1, 'forklift');
  const runs = play(last(out, 'jobGo')!.seed);
  adv(3_000);
  s.jobFinish(1, 'forklift', runs);
  assert.equal(last(out, 'jobDone')!.ok, false);
  s.jobFinish(1, 'forklift', runs);
  assert.match(last(out, 'jobDone')!.error, /No shift/);
  s.jobStart(1, 'forklift');
  adv(200_000);
  s.jobFinish(1, 'forklift', [999, 4]);
  assert.match(last(out, 'jobDone')!.error, /not valid/);
  s.jobStart(1, 'rocket');
  assert.equal(last(out, 'jobDone')!.ok, false);
});

test('a claimed score means nothing: pay comes only from the recording', () => {
  const { s, out, adv } = mk();
  s.jobStart(1, 'forklift');
  adv(200_000);
  s.jobFinish(1, 'forklift', [121, 9000]); // sitting still the whole shift
  const done = last(out, 'jobDone')!;
  assert.equal(done.ok, true);
  assert.equal(done.paid, 0);
});
