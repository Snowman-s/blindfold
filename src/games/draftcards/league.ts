import { GameError } from "../types";
import type { Rng } from "../../lib/rng";
import { CARDS } from "./cards";
import { card, initMatch, legalMoves, type MatchAction, type MatchState, playRound, score, type Side, winner } from "./match";

/**
 * draftcards v2 の全体の流れ: ドラフト（2 パック）→ 回戦ごとに「デッキ選び → 5 ラウンドの試合」→ 順位。
 * 1 対 1 の試合そのものは match.ts。ここは純粋関数で、状態は JSON にできる形だけを持つ。
 *
 * 4 人戦の 2 つの卓は同じ歩みで進める（どの段も、両卓の全員が出し終えたときに解決する）。
 * ルームの締め切りは 1 つで、同じ同時手番が続くのは currentPlayers が減っていくあいだだけなので、
 * 片方の卓だけ先に進めると、もう片方の卓の送信中の手が古い手番になり、締め切りも延びてしまう。
 */

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;
export const PACK_SIZE = 7;
export const PACKS = 2;
export const DECK_SIZE = 7;
export const LEAGUE_ROUNDS = 3;
/** 2 人戦のドラフトの席の数。空いた席は乱数で取る（パックが戻ってきたとき、相手が何を取ったかを読みにくくするため）。 */
export const TWO_PLAYER_DRAFT_SEATS = 4;

export type OutReason = "resigned" | "timedOut";
export type Phase = "draft" | "deck" | "match" | "over";
export type LeagueAction = { type: "pick"; card: number } | { type: "deck"; cards: number[] } | MatchAction;

export interface MatchResult {
  leagueRound: number;
  players: [string, string];
  /** 試合の点。不戦勝は null。 */
  scores: [number, number] | null;
  winner: string | null;
  walkover: boolean;
}

export interface Table {
  players: [string, string];
  /** デッキ選びの間は null。 */
  match: MatchState | null;
  /** この試合で各席が出した札（出した順）。 */
  played: [number[], number[]];
  done: boolean;
}

export interface LeagueState {
  players: string[];
  out: Record<string, OutReason>;
  /** 抜けた順番（同時に抜けた人は同じ値）。順位で、後に抜けた人を上にする。 */
  outAt: Record<string, number>;
  drops: number;
  phase: Phase;
  /** ドラフトの何パック目か（1 から）と、そのパックの何回目のピックか（1 から）。 */
  pack: number;
  pick: number;
  /** ドラフトの席。null は 2 人戦の空いた席。 */
  seats: (string | null)[];
  /** 席ごとの、今その席にあるパック。 */
  packs: number[][];
  /** まだ配っていないパック（隠し情報）。 */
  nextPacks: number[][];
  pools: Record<string, number[]>;
  /** このピックで選んだ札（隠し情報）。 */
  picks: Record<string, number>;
  /** 今の回戦（1 から）。ドラフト中は 0。 */
  leagueRound: number;
  tables: Table[];
  /** 前の回戦の卓（終わったときの状態）。最後のラウンドの結果と最終の点を view に出すため。 */
  prevTables: Table[];
  /** この回戦のデッキ（隠し情報）。 */
  decks: Record<string, number[]>;
  /** このラウンドに送った手（隠し情報）。 */
  acts: Record<string, MatchAction>;
  results: MatchResult[];
  /** プレイヤーごとの、このゲームでこれまでに出した札（重ねず、昇順。公開）。 */
  seen: Record<string, number[]>;
}

/** 回戦ごとの組み合わせ（席の番号）。3 人戦は各回戦で 1 人が休み、2 人戦は同じ組で最大 3 試合。 */
const PAIRINGS: Record<number, [number, number][][]> = {
  2: [[[0, 1]], [[0, 1]], [[0, 1]]],
  3: [[[0, 1]], [[0, 2]], [[1, 2]]],
  4: [
    [
      [0, 1],
      [2, 3],
    ],
    [
      [0, 2],
      [1, 3],
    ],
    [
      [0, 3],
      [1, 2],
    ],
  ],
};

export function pairings(players: string[]): [string, string][][] {
  return PAIRINGS[players.length]!.map((round) => round.map(([a, b]) => [players[a]!, players[b]!] as [string, string]));
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
export const active = (s: LeagueState): string[] => s.players.filter((p) => s.out[p] === undefined);
const liveTables = (s: LeagueState): Table[] => s.tables.filter((t) => !t.done);

/** 試合の中の席。 */
export function sideOf(t: Table, pid: string): Side | null {
  const k = t.players.indexOf(pid);
  return k < 0 ? null : (k as Side);
}
export const tableOf = (s: LeagueState, pid: string): Table | null => s.tables.find((t) => t.players.includes(pid)) ?? null;

export interface Standing {
  wins: number;
  points: number;
  matches: number;
}
export function standings(s: LeagueState): Record<string, Standing> {
  const out: Record<string, Standing> = Object.fromEntries(s.players.map((p) => [p, { wins: 0, points: 0, matches: 0 }]));
  for (const r of s.results) {
    r.players.forEach((p, k) => {
      const st = out[p]!;
      st.matches++;
      st.wins += r.winner === p ? 1 : r.winner === null && !r.walkover ? 0.5 : 0;
      if (r.scores) st.points += r.scores[k]!;
    });
  }
  return out;
}

// ---- 初め ----

export function initLeague(players: string[], rng: Rng): LeagueState {
  if (players.length < MIN_PLAYERS || players.length > MAX_PLAYERS || new Set(players).size !== players.length) {
    throw new GameError("BAD_REQUEST", `draftcards requires ${MIN_PLAYERS}-${MAX_PLAYERS} distinct players`);
  }
  const seats: (string | null)[] = players.length === 2 ? [players[0]!, null, players[1]!, null] : [...players];
  const ids = CARDS.map((c) => c.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
  }
  const deal = () => seats.map(() => ids.splice(0, PACK_SIZE));
  const packs = deal();
  const nextPacks = deal();
  return {
    players: [...players],
    out: {},
    outAt: {},
    drops: 0,
    phase: "draft",
    pack: 1,
    pick: 1,
    seats,
    packs,
    nextPacks,
    pools: Object.fromEntries(players.map((p) => [p, []])),
    picks: {},
    leagueRound: 0,
    tables: [],
    prevTables: [],
    decks: {},
    acts: {},
    results: [],
    seen: Object.fromEntries(players.map((p) => [p, []])),
  };
}

// ---- 進行 ----

/** 今行動できる人。 */
export function waiting(s: LeagueState): string[] {
  switch (s.phase) {
    case "draft":
      return active(s).filter((p) => s.picks[p] === undefined);
    case "deck":
      return liveTables(s)
        .flatMap((t) => t.players)
        .filter((p) => s.decks[p] === undefined);
    case "match":
      return liveTables(s)
        .flatMap((t) => t.players)
        .filter((p) => s.acts[p] === undefined);
    case "over":
      return [];
  }
}

function resolvePick(s: LeagueState, rng: Rng) {
  const n = s.seats.length;
  s.seats.forEach((p, k) => {
    const pack = s.packs[k]!;
    // 空いた席と抜けた人の席は、パックを止めないように乱数で取る
    const id = p !== null && s.out[p] === undefined ? s.picks[p]! : pack[rng.int(pack.length)]!;
    if (p !== null) s.pools[p]!.push(id);
    s.packs[k] = pack.filter((x) => x !== id);
  });
  s.picks = {};
  const packs = s.packs;
  // 奇数のパックは席順に次の席へ、偶数のパックは逆向きに
  const from = s.pack % 2 === 1 ? n - 1 : 1;
  s.packs = packs.map((_, k) => packs[(k + from) % n]!);
  s.pick++;
  if (s.packs[0]!.length > 1) return;
  s.seats.forEach((p, k) => {
    if (p !== null) s.pools[p]!.push(...s.packs[k]!);
  });
  if (s.pack < PACKS) {
    s.pack++;
    s.pick = 1;
    s.packs = s.nextPacks;
    s.nextPacks = [];
  } else {
    s.packs = [];
    startLeagueRound(s, 1);
  }
}

function startLeagueRound(s: LeagueState, n: number) {
  s.decks = {};
  s.acts = {};
  if (s.tables.length > 0) s.prevTables = s.tables;
  s.tables = [];
  if (n > LEAGUE_ROUNDS || seriesDecided(s, n)) {
    s.phase = "over";
    return;
  }
  s.leagueRound = n;
  s.phase = "deck";
  for (const players of pairings(s.players)[n - 1]!) {
    const t: Table = { players, match: null, played: [[], []], done: false };
    s.tables.push(t);
    if (players.some((p) => s.out[p] !== undefined)) walkover(s, t);
  }
}

/** 2 人戦は、残りの試合をすべて取っても追いつけないほど差がついたら終わる。 */
function seriesDecided(s: LeagueState, next: number): boolean {
  if (s.players.length !== 2) return false;
  const st = standings(s);
  const [a, b] = s.players.map((p) => st[p]!.wins);
  return Math.abs(a! - b!) > LEAGUE_ROUNDS - next + 1;
}

/** 卓を不戦勝で終える。残っている方の勝ち（両方とも抜けていれば勝者なし）。 */
function walkover(s: LeagueState, t: Table) {
  const left = t.players.filter((p) => s.out[p] === undefined);
  t.done = true;
  s.results.push({ leagueRound: s.leagueRound, players: [...t.players], scores: null, winner: left.length === 1 ? left[0]! : null, walkover: true });
}

function playTables(s: LeagueState) {
  for (const t of liveTables(s)) {
    const acts = t.players.map((p) => s.acts[p]!) as [MatchAction, MatchAction];
    acts.forEach((a, k) => {
      if (a.type !== "play") return;
      t.played[k]!.push(a.card);
      const seen = s.seen[t.players[k]!]!;
      if (!seen.includes(a.card)) {
        seen.push(a.card);
        seen.sort((x, y) => x - y);
      }
    });
    const m = playRound(t.match!, acts);
    t.match = m;
    if (m.over) {
      t.done = true;
      const w = winner(m);
      s.results.push({ leagueRound: s.leagueRound, players: [...t.players], scores: [score(m, 0), score(m, 1)], winner: w === null ? null : t.players[w], walkover: false });
    }
  }
  s.acts = {};
}

/** 待つ人がいなくなったときに 1 段進める。 */
function step(s: LeagueState, rng: Rng) {
  if (active(s).length <= 1) {
    s.phase = "over";
    return;
  }
  switch (s.phase) {
    case "draft":
      resolvePick(s, rng);
      return;
    case "deck":
      if (liveTables(s).length === 0) return startLeagueRound(s, s.leagueRound + 1);
      for (const t of liveTables(s)) t.match = initMatch([s.decks[t.players[0]]!, s.decks[t.players[1]]!]);
      s.phase = "match";
      return;
    case "match":
      if (liveTables(s).length === 0) return startLeagueRound(s, s.leagueRound + 1);
      playTables(s);
      return;
    case "over":
      return;
  }
}

/** 誰かが行動できるか、終わるまで進める（currentPlayers を空のまま止めない）。 */
function advance(s: LeagueState, rng: Rng) {
  while (s.phase !== "over" && (waiting(s).length === 0 || active(s).length <= 1)) step(s, rng);
  if (s.phase === "over") {
    s.picks = {};
    s.decks = {};
    s.acts = {};
  }
}

// ---- 手 ----

export function applyAction(s0: LeagueState, pid: string, a: LeagueAction, rng: Rng): LeagueState {
  if (s0.phase === "over") throw new GameError("ILLEGAL_ACTION", "the game is over");
  if (!s0.players.includes(pid) || s0.out[pid] !== undefined) throw new GameError("NOT_YOUR_TURN", "you are not in the game");
  if (!waiting(s0).includes(pid)) {
    const resting = (s0.phase === "deck" || s0.phase === "match") && tableOf(s0, pid) === null;
    throw new GameError("NOT_YOUR_TURN", resting ? "you sit out this league round" : "you have already acted this turn");
  }
  const s = clone(s0);
  switch (s.phase) {
    case "draft": {
      if (a.type !== "pick") throw new GameError("ILLEGAL_ACTION", 'the draft is on: send { "type": "pick", "card": <a card in pack> }');
      const pack = s.packs[s.seats.indexOf(pid)]!;
      if (!pack.includes(a.card)) throw new GameError("ILLEGAL_ACTION", `card #${a.card} is not in your pack`);
      s.picks[pid] = a.card;
      break;
    }
    case "deck": {
      if (a.type !== "deck") throw new GameError("ILLEGAL_ACTION", `choose your deck: send { "type": "deck", "cards": [${DECK_SIZE} cards from your pool] }`);
      if (a.cards.length !== DECK_SIZE || new Set(a.cards).size !== DECK_SIZE) throw new GameError("ILLEGAL_ACTION", `a deck is ${DECK_SIZE} different cards`);
      const pool = s.pools[pid]!;
      const missing = a.cards.find((id) => !pool.includes(id));
      if (missing !== undefined) throw new GameError("ILLEGAL_ACTION", `card #${missing} is not in your pool`);
      s.decks[pid] = [...a.cards];
      break;
    }
    case "match": {
      if (a.type !== "pass" && a.type !== "play") throw new GameError("ILLEGAL_ACTION", 'a match is on: send { "type": "pass" } or { "type": "play", "card": <a card in hand> }');
      const t = tableOf(s, pid)!;
      const side = sideOf(t, pid)!;
      const m = t.match!;
      if (a.type === "play") {
        if (!m.p[side].hand.includes(a.card)) throw new GameError("ILLEGAL_ACTION", `card #${a.card} is not in your hand`);
        const c = card(a.card);
        const field = m.p[side === 0 ? 1 : 0].field.map((f) => f.id);
        if (c.chooses === "card") {
          if (field.length === 0) throw new GameError("ILLEGAL_ACTION", `card #${c.id} needs a card in your opponent's field, and there is none`);
          if (a.target === undefined || !field.includes(a.target)) {
            throw new GameError("ILLEGAL_ACTION", `card #${c.id} needs "target": a card in your opponent's field (${field.join(", ")})`);
          }
        } else if (a.target !== undefined) throw new GameError("ILLEGAL_ACTION", `card #${c.id} does not target a card`);
        s.acts[pid] = { type: "play", card: a.card, ...(a.target === undefined ? {} : { target: a.target }) };
      } else s.acts[pid] = { type: "pass" };
      break;
    }
  }
  advance(s, rng);
  return s;
}

/**
 * 抜けさせる。送った手は捨て、試合中・デッキ選び中の卓は相手の不戦勝になり、残りの試合も不戦勝になる（startLeagueRound）。
 * ドラフト中なら、その席は乱数で取り続ける。
 */
export function drop(s0: LeagueState, pids: string[], why: OutReason, rng: Rng): LeagueState {
  const s = clone(s0);
  const now = pids.filter((p) => s.players.includes(p) && s.out[p] === undefined);
  for (const p of now) {
    s.out[p] = why;
    s.outAt[p] = s.drops;
    delete s.picks[p];
    delete s.decks[p];
    delete s.acts[p];
  }
  if (now.length > 0) s.drops++;
  for (const t of liveTables(s)) {
    if (t.players.some((p) => now.includes(p))) {
      for (const p of t.players) delete s.acts[p];
      walkover(s, t);
    }
  }
  advance(s, rng);
  return s;
}

// ---- 結果 ----

export function leagueResult(s: LeagueState): { winners: string[]; scores: Record<string, number> } | null {
  if (s.phase !== "over") return null;
  const st = standings(s);
  const scores = Object.fromEntries(s.players.map((p) => [p, st[p]!.wins]));
  const left = active(s);
  if (left.length === 0) return { winners: [], scores };
  const best = Math.max(...left.map((p) => st[p]!.wins));
  const top = left.filter((p) => st[p]!.wins === best);
  const bestPoints = Math.max(...top.map((p) => st[p]!.points));
  return { winners: top.filter((p) => st[p]!.points === bestPoints), scores };
}

/** 試合で今送れる手（練習相手が使う。デッキ選びは列挙しない）。 */
export function matchMoves(s: LeagueState, pid: string): MatchAction[] {
  const t = tableOf(s, pid);
  if (!t?.match || t.done) return [];
  return legalMoves(t.match, sideOf(t, pid)!);
}
