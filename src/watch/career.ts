// Careers in the two competitive series: Grand Prix racing and Aetherfall arena fighting.
//
// You start as a free agent in Division 3. Teams in your division (and the ones below) offer contracts. A contract pays a
// salary every event plus win/podium bonuses, runs for a number of events and can be bought out early. Your form rating moves
// with results; at 40 you can sign in Division 2 and at 70 in Division 1. Higher divisions mean tougher bots, better pay and
// bigger prizes. Everything here is pure logic: the wallet calls it when an event ends.
//
// NOTE: like the rest of the Watch-mode wallet this is client-side. The server does not verify the results (see DEVELOPMENT.md).

export type Series = 'racing' | 'arena';
export type Division = 1 | 2 | 3;

export interface TeamDef {
  id: string;
  series: Series;
  name: string;
  division: Division;
  /** Livery colour. */
  color: string;
  /** Pay per event. */
  salary: number;
  /** Bonus for a win (a podium in racing earns half of it). */
  win: number;
  /** Contract length in events. */
  length: number;
}

const T = (id: string, series: Series, name: string, division: Division, color: string, salary: number, win: number, length: number): TeamDef => ({ id, series, name, division, color, salary, win, length });

export const TEAMS: ReadonlyArray<TeamDef> = [
  T('r3a', 'racing', 'Gravel Pit Racing', 3, '#9aa0a6', 120, 150, 4),
  T('r3b', 'racing', 'Hobbs & Daughters Motorsport', 3, '#c58b4a', 150, 140, 4),
  T('r3c', 'racing', 'Rookie Row Academy', 3, '#4aa8c5', 100, 200, 6),
  T('r2a', 'racing', 'Cobalt Reach Racing', 2, '#2f6fe0', 380, 400, 5),
  T('r2b', 'racing', 'Ember Works', 2, '#e0572f', 440, 350, 5),
  T('r2c', 'racing', 'Northgate Speed Co.', 2, '#3aa06a', 350, 480, 6),
  T('r1a', 'racing', 'Scuderia Aurelia', 1, '#d11a2a', 1100, 1200, 6),
  T('r1b', 'racing', 'Silverline Grand Prix', 1, '#d8dde3', 1250, 1000, 6),
  T('r1c', 'racing', 'Helix Dynamics', 1, '#f2c230', 1000, 1500, 8),
  T('a3a', 'arena', 'Iron Pit Brawlers', 3, '#9aa0a6', 100, 140, 4),
  T('a3b', 'arena', 'Dustbowl Duelists', 3, '#c58b4a', 130, 120, 4),
  T('a2a', 'arena', 'Crimson Guild', 2, '#c0392b', 340, 380, 5),
  T('a2b', 'arena', 'Tideborn Company', 2, '#2f8fe0', 380, 340, 5),
  T('a1a', 'arena', 'The Aether Legion', 1, '#8e5cf0', 1000, 1100, 6),
  T('a1b', 'arena', 'Sunforged Vanguard', 1, '#f2a230', 1150, 950, 6),
];

export const DIVISION_NAME: Record<Division, string> = { 3: 'Division 3 (Rookie)', 2: 'Division 2 (Pro)', 1: 'Division 1 (Elite)' };
/** Form rating needed to sign with a team of this division. */
export const MIN_RATING: Record<Division, number> = { 3: 0, 2: 40, 1: 70 };
/** Prize multiplier for events fought in the division you play in. */
export const PRIZE_MULT: Record<Division, number> = { 3: 1, 2: 1.5, 1: 2.2 };
/** Bot skill of racing events in each division. */
export const DIV_DIFFICULTY: Record<Division, 'easy' | 'medium' | 'hard'> = { 3: 'easy', 2: 'medium', 1: 'hard' };
/** Fraction of the remaining salary paid to leave a contract early. */
export const BUYOUT = 0.35;

export interface Contract {
  teamId: string;
  /** Events left. */
  left: number;
  earned: number;
}

export interface SeriesCareer {
  rating: number;
  events: number;
  wins: number;
  podiums: number;
  points: number;
  contract: Contract | null;
  /** Result log, newest last. */
  log: string[];
}

export interface Career {
  racing: SeriesCareer;
  arena: SeriesCareer;
}

export function newSeriesCareer(): SeriesCareer {
  return { rating: 20, events: 0, wins: 0, podiums: 0, points: 0, contract: null, log: [] };
}
export function newCareer(): Career {
  return { racing: newSeriesCareer(), arena: newSeriesCareer() };
}

export function teamById(id: string): TeamDef | undefined {
  return TEAMS.find((t) => t.id === id);
}

/** The division you are at: set by your form, or by your contract if that is lower. */
export function divisionOf(c: SeriesCareer): Division {
  const byForm: Division = c.rating >= MIN_RATING[1] ? 1 : c.rating >= MIN_RATING[2] ? 2 : 3;
  const t = c.contract ? teamById(c.contract.teamId) : undefined;
  return t ? t.division : byForm;
}

/** Contracts you may sign right now. */
export function offers(series: Series, c: SeriesCareer): TeamDef[] {
  if (c.contract) return [];
  return TEAMS.filter((t) => t.series === series && c.rating >= MIN_RATING[t.division]);
}

export function sign(series: Series, c: SeriesCareer, teamId: string): string | null {
  const t = teamById(teamId);
  if (!t || t.series !== series) return 'No such team.';
  if (c.contract) return 'You already have a contract. Finish it or buy it out first.';
  if (c.rating < MIN_RATING[t.division]) return `${t.name} want a form rating of ${MIN_RATING[t.division]}+.`;
  c.contract = { teamId: t.id, left: t.length, earned: 0 };
  return null;
}

export function buyoutCost(c: SeriesCareer): number {
  const t = c.contract ? teamById(c.contract.teamId) : undefined;
  return t && c.contract ? Math.round(t.salary * c.contract.left * BUYOUT) : 0;
}

/** Leave the contract early. Returns the fee to pay, or null if you have none. */
export function buyout(c: SeriesCareer): number | null {
  if (!c.contract) return null;
  const fee = buyoutCost(c);
  c.contract = null;
  return fee;
}

export interface EventResult {
  /** Money paid by the team: salary plus bonuses (the prize itself is paid by the event). */
  pay: number;
  /** Extra prize on top of the base prize, from the division multiplier. */
  prizeBonus: number;
  ratingDelta: number;
  text: string;
  /** The contract ran out with this event. */
  expired: boolean;
  promoted: Division | null;
}

function pointsFor(place: number): number {
  return [25, 18, 15, 12, 10, 8, 6, 4, 2, 1][place - 1] ?? 0;
}

/** Record a finished event. `place` is 1-based; `field` the number of competitors (arena: 2 = won/lost). `basePrize` is what the event already pays. */
export function recordEvent(series: Series, c: SeriesCareer, place: number, field: number, basePrize: number): EventResult {
  const before = divisionOf(c);
  const formBefore: Division = c.rating >= MIN_RATING[1] ? 1 : c.rating >= MIN_RATING[2] ? 2 : 3;
  const win = place === 1;
  const podium = place <= 3 && field >= 4;
  c.events++;
  if (win) c.wins++;
  if (podium) c.podiums++;
  c.points += series === 'racing' ? pointsFor(place) : win ? 25 : 5;
  // Form: winning raises it, finishing at the back lowers it.
  const half = Math.ceil(field / 2);
  const ratingDelta = series === 'racing' ? (win ? 8 : place === 2 ? 5 : place === 3 ? 3 : place <= half ? 1 : -2) : win ? 7 : -3;
  c.rating = Math.max(0, Math.min(100, c.rating + ratingDelta));
  let pay = 0;
  let expired = false;
  let text = '';
  const t = c.contract ? teamById(c.contract.teamId) : undefined;
  if (c.contract && t) {
    pay = t.salary + (win ? t.win : podium ? Math.round(t.win / 2) : 0);
    c.contract.earned += pay;
    c.contract.left--;
    text = `${t.name}: salary $${t.salary}${win ? ` + win bonus $${t.win}` : podium ? ` + podium bonus $${Math.round(t.win / 2)}` : ''}`;
    if (c.contract.left <= 0) {
      expired = true;
      c.contract = null;
      text += '. Contract complete.';
    }
  }
  const prizeBonus = Math.round(basePrize * (PRIZE_MULT[before] - 1));
  const newForm: Division = c.rating >= MIN_RATING[1] ? 1 : c.rating >= MIN_RATING[2] ? 2 : 3;
  const promoted = newForm < formBefore ? newForm : null;
  c.log.push(`${series === 'racing' ? `P${place}/${field}` : win ? 'Won' : 'Lost'} · form ${ratingDelta >= 0 ? '+' : ''}${ratingDelta}${pay ? ` · +$${pay}` : ''}`);
  if (c.log.length > 12) c.log.shift();
  return { pay, prizeBonus, ratingDelta, text, expired, promoted };
}

/** Keep a loaded career well-formed. */
export function saneCareer(v: unknown): Career {
  const base = newCareer();
  if (!v || typeof v !== 'object') return base;
  const one = (x: unknown, series: Series): SeriesCareer => {
    const o = x as Partial<SeriesCareer> | undefined;
    const r = newSeriesCareer();
    if (!o || typeof o !== 'object') return r;
    const n = (q: unknown, d: number) => (Number.isFinite(Number(q)) ? Number(q) : d);
    r.rating = Math.max(0, Math.min(100, n(o.rating, 20)));
    r.events = Math.max(0, Math.floor(n(o.events, 0)));
    r.wins = Math.max(0, Math.floor(n(o.wins, 0)));
    r.podiums = Math.max(0, Math.floor(n(o.podiums, 0)));
    r.points = Math.max(0, Math.floor(n(o.points, 0)));
    const c = o.contract;
    const t = c && typeof c.teamId === 'string' ? teamById(c.teamId) : undefined;
    if (c && t && t.series === series) r.contract = { teamId: t.id, left: Math.max(1, Math.min(t.length, Math.floor(n(c.left, t.length)))), earned: Math.max(0, Math.floor(n(c.earned, 0))) };
    r.log = Array.isArray(o.log) ? o.log.filter((s) => typeof s === 'string').slice(-12).map((s) => s.slice(0, 80)) : [];
    return r;
  };
  const o = v as Partial<Career>;
  return { racing: one(o.racing, 'racing'), arena: one(o.arena, 'arena') };
}

/** Arena rings need form: the Veterans' Cage wants Division 2 form, the Champions' Sands Division 1. */
export function ringLock(arenaRating: number, tierId: string): string | null {
  const need = tierId === 'veteran' ? MIN_RATING[2] : tierId === 'champion' ? MIN_RATING[1] : 0;
  return arenaRating >= need ? null : `This ring needs an arena form rating of ${need} (yours is ${Math.round(arenaRating)}). Win fights in lower rings.`;
}
