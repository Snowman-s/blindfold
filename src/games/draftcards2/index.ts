import { GameError, type GameDefinition } from "../types";
import { createRng, type Rng } from "../../lib/rng";
import { CARDS } from "./cards";
import { catalogDocs, docs } from "./docs";
import {
  active,
  applyAction,
  DECK_SIZE,
  drop,
  initLeague,
  type LeagueState,
  leagueResult,
  MAX_PLAYERS,
  MIN_PLAYERS,
  pairings,
  sideOf,
  standings,
  type Table,
  tableOf,
  waiting,
} from "./league";
import { card, effectiveCost, FIELD_LIMIT, ROUNDS, type RoundRecord, score, type Side } from "./match";
import { type Card, RESOURCES } from "./model";
import { decide, RATING } from "./practice";
import { actionSchema, cardSchema, type DraftCardsAction, type PublicCard, viewSchema } from "./schemas";
import { cardText } from "./text";

/**
 * draftcards v2（効果を英文で書くカードのドラフトと、1 対 1 の試合のリーグ。2〜4 人）。
 * 流れは league.ts、1 試合は match.ts、カードは cards.ts、英文は text.ts、説明（英語）は docs.ts。
 * 乱数は init（パックを配る）と、ドラフトで空いた席・抜けた人の席が取るときだけ引く。
 */

export function publicCard(c: Card): PublicCard {
  const cost: PublicCard["cost"] = {};
  for (const k of RESOURCES) if (c.cost[k]) cost[k] = c.cost[k];
  return {
    id: c.id,
    kind: c.kind,
    cost,
    speed: c.speed,
    chooses: c.chooses,
    bends: c.kind === "rule" ? c.bends : null,
    stay: c.kind === "rule" ? c.stay : null,
    text: cardText(c),
  };
}

const asc = (xs: number[]): number[] => [...xs].sort((a, b) => a - b);

function recordView(r: RoundRecord) {
  return {
    passed: r.passed,
    played: r.played && { card: r.played.id, target: r.played.target },
    returned: r.returned,
    unpaid: r.unpaid,
    protectedByCard: r.protectedByCard,
    // 0 は基本ルールの効果（相手には当たらないので、ふつうは入らない）
    stopped: r.stopped.filter((id) => id !== 0),
    lost: { ...r.lost },
    leftField: [...r.leftField],
  };
}

function tableView(s: LeagueState, t: Table) {
  const m = t.match;
  const ready = Object.fromEntries(
    t.players.map((p) => [p, !t.done && (s.phase === "deck" ? s.decks[p] !== undefined : s.acts[p] !== undefined)]),
  );
  return {
    players: [...t.players] as [string, string],
    done: t.done,
    round: m ? Math.min(m.round, ROUNDS) : null,
    ready,
    sides: m
      ? Object.fromEntries(
          t.players.map((p, k) => {
            const ps = m.p[k]!;
            return [
              p,
              {
                ...ps.res,
                score: score(m, k as Side),
                handCount: ps.hand.length,
                field: ps.field.map((f) => ({
                  card: f.id,
                  roundsLeft: f.roundsLeft,
                  entered: f.entered,
                  suppressedUntil: f.suppressedUntil !== null && f.suppressedUntil >= m.round ? Math.min(f.suppressedUntil, ROUNDS) : null,
                })),
                scoreBonus: ps.scoreBonus,
                heavyPlayed: ps.heavyPlayed,
                stoppedRounds: ps.stoppedRounds,
                played: [...t.played[k]!],
              },
            ];
          }),
        )
      : null,
    lastRound: m?.prev
      ? { round: m.round - 1, sides: Object.fromEntries(t.players.map((p, k) => [p, recordView(m.prev![k]!)])) }
      : null,
  };
}

function view(s: LeagueState, pid: string | null) {
  const v: Record<string, unknown> = {
    phase: s.phase,
    players: [...s.players],
    out: { ...s.out },
    draft: s.phase === "draft" ? { pack: s.pack, pick: s.pick } : null,
    leagueRound: s.leagueRound,
    pairings: pairings(s.players),
    standings: standings(s),
    results: s.results,
    seen: s.seen,
    tables: s.tables.map((t) => tableView(s, t)),
    previousTables: s.prevTables.map((t) => tableView(s, t)),
  };
  if (pid !== null && s.players.includes(pid)) {
    v.pack = s.phase === "draft" ? asc(s.packs[s.seats.indexOf(pid)]!) : [];
    v.pool = asc(s.pools[pid]!);
    const t = tableOf(s, pid);
    v.deck = t && s.decks[pid] ? asc(s.decks[pid]) : null;
    const k = t ? sideOf(t, pid) : null;
    v.hand =
      t?.match && !t.done && k !== null
        ? asc(t.match.p[k].hand).map((id) => ({ card: id, cost: effectiveCost(t.match!, k, card(id)) }))
        : [];
    v.sent =
      s.phase === "draft" ? (s.picks[pid] !== undefined ? { type: "pick", card: s.picks[pid] } : null)
      : s.phase === "deck" && t && !t.done ? (s.decks[pid] ? { type: "deck", cards: asc(s.decks[pid]) } : null)
      : s.phase === "match" && t && !t.done ? (s.acts[pid] ?? null)
      : null;
  }
  return JSON.parse(JSON.stringify(v)) as unknown;
}

// ---- 練習相手 ----
// ドラフトとデッキは見積もり（RATING）で、試合の手は 1 手 1 本のロールアウト（practice.ts の decide）で選ぶ。

const isRule = (id: number): boolean => card(id).kind === "rule";
const rated = (ids: number[], rng: Rng) =>
  ids.map((id) => ({ id, v: RATING.get(id)! + rng.next() * 0.3 })).sort((a, b) => b.v - a.v);

/**
 * デッキ: ルールの札は場の上限（3 枚）まで、残りは一度きりの札から、見積もりの高い順に。
 * 見積もりだけで選ぶとルールの札ばかりになり、毎ラウンド入ったときの効果（2 A と 2 B）を出し合う引き分けになる。
 */
function practiceDeck(pool: number[], rng: Rng): number[] {
  const order = rated(pool, rng).map((x) => x.id);
  const rules = order.filter(isRule).slice(0, FIELD_LIMIT);
  // 一度きりの札が足りないときだけ、残りのルールの札で埋める
  const rest = [...order.filter((id) => !isRule(id)), ...order.filter((id) => isRule(id) && !rules.includes(id))];
  return [...rules, ...rest].slice(0, DECK_SIZE);
}

function practice(s: LeagueState, pid: string, rng: Rng): DraftCardsAction {
  switch (s.phase) {
    case "draft": {
      // デッキに入れるルールの札は 3 枚までなので、4 枚より多くは、ほかに取れる札が無いときだけ取る
      const enough = s.pools[pid]!.filter(isRule).length >= FIELD_LIMIT + 1;
      const pack = s.packs[s.seats.indexOf(pid)]!;
      const best = pack
        .map((id) => ({ id, v: RATING.get(id)! - (enough && isRule(id) ? 100 : 0) + rng.next() * 0.3 }))
        .sort((a, b) => b.v - a.v)[0]!;
      return { type: "pick", card: best.id };
    }
    case "deck":
      return { type: "deck", cards: practiceDeck(s.pools[pid]!, rng) };
    default: {
      const t = tableOf(s, pid)!;
      return decide(t.match!, sideOf(t, pid)!, rng);
    }
  }
}

// ---- 本体 ----

export const draftcards2: GameDefinition<LeagueState, DraftCardsAction> = {
  id: "draftcards2",
  rulesVersion: 1,
  viewVersion: 1,
  minPlayers: MIN_PLAYERS,
  maxPlayers: MAX_PLAYERS,
  actionSchema,
  viewSchema,
  docs,
  catalog: { schema: cardSchema, items: CARDS.map(publicCard), docs: catalogDocs },

  init(players, seed) {
    return initLeague(players, createRng(seed));
  },

  currentPlayers: waiting,

  apply(s, pid, a, rng) {
    return applyAction(s, pid, a, rng);
  },

  view,

  result: leagueResult,

  onTimeout(s, pids, rng) {
    return drop(s, pids, "timedOut", rng);
  },

  onResign(s, pid, rng) {
    if (s.phase === "over") throw new GameError("ILLEGAL_ACTION", "the game is over");
    if (!active(s).includes(pid)) throw new GameError("ILLEGAL_ACTION", "you have already left the game");
    return drop(s, [pid], "resigned", rng);
  },

  practiceAction: practice,
};
