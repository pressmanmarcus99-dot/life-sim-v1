import test from 'node:test';
import assert from 'node:assert/strict';
import { newCareer, offers, sign, recordEvent, buyout, buyoutCost, divisionOf, saneCareer, TEAMS } from '../src/watch/career';
import { Wallet } from '../src/watch/save';

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };

test('rookies see Division 3 offers only; form unlocks higher divisions', () => {
  const c = newCareer().racing;
  assert.ok(offers('racing', c).every((t) => t.division === 3));
  c.rating = 45;
  assert.ok(offers('racing', c).some((t) => t.division === 2));
  assert.ok(!offers('racing', c).some((t) => t.division === 1));
  c.rating = 80;
  assert.ok(offers('racing', c).some((t) => t.division === 1));
  assert.ok(offers('arena', c).every((t) => t.series === 'arena'));
});

test('contracts: signing, pay per event, expiry, buyout, no double contracts', () => {
  const c = newCareer().racing;
  assert.ok(sign('racing', c, 'r1a'), 'too high a division');
  assert.equal(sign('racing', c, 'r3a'), null);
  assert.ok(sign('racing', c, 'r3b'));
  const t = TEAMS.find((x) => x.id === 'r3a')!;
  const r = recordEvent('racing', c, 1, 8, 500);
  assert.equal(r.pay, t.salary + t.win);
  assert.equal(c.contract!.left, t.length - 1);
  assert.ok(buyoutCost(c) > 0);
  for (let i = 0; i < t.length - 1; i++) recordEvent('racing', c, 5, 8, 100);
  assert.equal(c.contract, null);
  assert.equal(sign('racing', c, 'r3a'), null);
  assert.ok((buyout(c) ?? -1) > 0);
});

test('winning raises form into promotion; division multiplies prizes', () => {
  const c = newCareer().racing;
  let promoted = null as number | null;
  for (let i = 0; i < 4; i++) promoted = recordEvent('racing', c, 1, 8, 500).promoted ?? promoted;
  assert.equal(promoted, 2);
  assert.equal(divisionOf(c), 2);
  const r = recordEvent('racing', c, 4, 8, 400);
  assert.equal(r.prizeBonus, 200); // Division 2 pays 1.5x
});

test('wallet pays team money, persists careers, old saves load as rookies', () => {
  const store = mem();
  const w = new Wallet(store);
  w.data.money = 1000;
  assert.equal(w.signContract('arena', 'a3a'), null);
  const before = w.money;
  const r = w.careerEvent('arena', 1, 2, 300);
  assert.ok(w.money > before && r.pay > 0);
  w.save();
  assert.equal(new Wallet(store).data.career.arena.contract?.teamId, 'a3a');
  // an older save without a career
  const old = JSON.parse(w.exportJson());
  delete old.career;
  store.setItem('f1game.watch.save.v2', JSON.stringify(old));
  const w2 = new Wallet(store);
  assert.equal(w2.data.career.racing.rating, 20);
  assert.equal(w2.data.career.arena.contract, null);
  w2.data.career.racing.rating = 50;
  w2.data.career.racing.contract = { teamId: 'a3a', left: 3, earned: 0 };
  assert.equal(saneCareer(w2.data.career).racing.contract, null, 'a team from the wrong series is dropped');
  w2.data.money = 1;
  w2.data.career.arena.contract = { teamId: 'a3a', left: 4, earned: 0 };
  assert.ok(w2.buyOutContract('arena')?.includes('buyout'));
});
