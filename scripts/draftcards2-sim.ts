/**
 * draftcards v2 の釣り合いを測るシミュレーター（配らない）。エンジンは src/games/draftcards2 をそのまま使う。
 *
 *   pnpm tsx scripts/draftcards2-sim.ts [--leagues 200] [--seed sim] [--opp uniform|greedy|passy|smart] [--temp 0.08] [--k 4] [--draft rated|random|lane]
 *
 * 1 リーグ = 4 人でドラフト（7 枚 × 2 パック）→ 3 回戦の総当たり。試合ごとに 14 枚から 7 枚を選ぶ。
 * --draft random はドラフトもデッキ選びも乱数にする。札そのものの強さを見るときはこちらを使う（rated は bot の見積もりの偏りが入る）。
 * bot の手の決め方: 自分の手ごとに、相手の手を --opp のモデルで k 回引き、残りのラウンドを軽い方針で流して、勝ちの割合で選ぶ。
 * 相手のモデルは結果を大きく変える（読み合いの札は、相手を素朴に読むと低く出る）ので、少なくとも 2 通りで回して比べること。
 * --opp smart は読み合いを測るためのモデル: 相手の手ごとの見込みを相手の側から計算し、良い手ほど選ばれやすい確率（温度 --temp の softmax）にする。
 *   同時に出すので相手の手はこちらの手に左右されず、1 ラウンドに 1 回だけ計算すればよい。相手の手札（= 残りのデッキ）は知っている前提。
 * --draft lane は、各席に方向を 1 つ割り当て、その方向の札を優先して取る。方向どうしの相性を測るときに使う。
 */
import { CARDS } from "../src/games/draftcards2/cards";
import {
  card,
  effectiveCost,
  initMatch,
  legalMoves,
  type MatchAction,
  type MatchState,
  playRound,
  ROUNDS,
  score,
  type Side,
  winner,
} from "../src/games/draftcards2/match";
import { type Card, type Op, RESOURCES } from "../src/games/draftcards2/model";
import { createRng, type Rng } from "../src/lib/rng";
import { DIRECTION_LABEL, DIRECTIONS, type Direction, directionOf, GROUP_LABEL, GROUP_OF, GROUPS, leaning } from "./draftcards2-directions";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i]!.replace(/^--/, ""), process.argv[i + 1] ?? "");
const LEAGUES = Number(args.get("leagues") ?? 200);
const SEED = args.get("seed") ?? "sim";
const OPP = (args.get("opp") ?? "uniform") as "uniform" | "greedy" | "passy" | "smart";
const TEMP = Number(args.get("temp") ?? 0.08);
const K = Number(args.get("k") ?? 4);
const DRAFT = (args.get("draft") ?? "rated") as "rated" | "random" | "lane";
const PLAYERS = 4;
const PACK = 7;

const rng = createRng(SEED);
const other = (i: Side): Side => (i === 0 ? 1 : 0);
const pick = <T>(xs: T[], r: Rng): T => xs[r.int(xs.length)]!;

// ---- 軽い見積もり（ロールアウトと、相手のモデルの greedy） ----

/** 効果の、自分のリソースへのおおよその増減（相手への効果は割り引いて自分の得に数える）。 */
function roughGain(s: MatchState, i: Side, ops: Op[], out: { A: number; B: number; C: number; extra: number }) {
  for (const o of ops) {
    switch (o.op) {
      case "get": {
        const n = typeof o.n === "number" ? o.n : (o.n.plus ?? 0) + o.n.times * Math.min(o.n.max ?? 9, o.n.per === "yourFieldCards" ? s.p[i].field.length : 1);
        if (o.who === "you") out[o.res] += n;
        else out.extra -= n * 0.4;
        break;
      }
      case "lose":
        if (o.who === "you") out[o.res === "smaller" ? "A" : o.res] -= typeof o.n === "number" ? o.n : 1;
        else out.extra += (typeof o.n === "number" ? o.n : 1) * (o.res === "C" ? 0.6 : 0.5);
        break;
      case "take":
        out[o.res] += o.n * 0.6;
        out.extra += o.n * 0.3;
        break;
      case "if": {
        const a = { A: 0, B: 0, C: 0, extra: 0 };
        const b = { A: 0, B: 0, C: 0, extra: 0 };
        roughGain(s, i, o.then, a);
        roughGain(s, i, o.else ?? [], b);
        for (const k of ["A", "B", "C", "extra"] as const) out[k] += (a[k] + b[k]) / 2;
        break;
      }
      case "later":
        roughGain(s, i, o.ops, out);
        break;
      case "drainC":
        out.A += Math.min(s.p[i].res.C, o.max) * o.perC + o.plus;
        out.C -= s.p[i].res.C;
        break;
      case "scoreBonus":
        out.extra += o.n;
        break;
      default:
        out.extra += 0.6; // 守り・打ち消し・外す札などは、状況しだいなので一律の小さな値
    }
  }
}

/** 手の軽い値打ち。min(A, B) の増え方を主に、C は残りのラウンドが少ないほど安く見る。 */
function quickValue(s: MatchState, i: Side, m: MatchAction): number {
  const r = s.p[i].res;
  const d = { A: 0, B: 0, C: 0, extra: 0 };
  if (m.type === "pass") {
    d.A += 1;
    d.B += 1;
  } else {
    const c = card(m.card);
    const cost = effectiveCost(s, i, c);
    if (RESOURCES.some((k) => r[k] < cost[k])) return -2;
    d.A -= cost.A;
    d.B -= cost.B;
    d.C -= cost.C;
    roughGain(s, i, c.resolves, d);
    if (c.kind === "rule") d.extra += c.bends === "score" || c.bends === "hand" ? 1.5 : 0.5 * (ROUNDS - s.round);
  }
  const cW = (0.8 * (ROUNDS - s.round)) / ROUNDS;
  return Math.min(r.A + d.A, r.B + d.B) - Math.min(r.A, r.B) + 0.3 * (d.A + d.B) + cW * d.C + d.extra;
}

function greedy(s: MatchState, i: Side, r: Rng): MatchAction {
  const moves = legalMoves(s, i);
  let best = moves[0]!;
  let bv = -Infinity;
  for (const m of moves) {
    const v = quickValue(s, i, m) + r.next() * 0.2;
    if (v > bv) [best, bv] = [m, v];
  }
  return best;
}

function opponentGuess(s: MatchState, j: Side, r: Rng): MatchAction {
  const moves = legalMoves(s, j);
  if (OPP === "greedy") return greedy(s, j, r);
  if (OPP === "passy" && r.next() < 0.5) return { type: "pass" };
  return pick(moves, r);
}

function rollout(s0: MatchState, r: Rng): MatchState {
  let s = s0;
  while (!s.over) s = playRound(s, [greedy(s, 0, r), greedy(s, 1, r)]);
  return s;
}

const outcome = (s: MatchState, i: Side): number => {
  const w = winner(s);
  return (w === null ? 0.5 : w === i ? 1 : 0) + 0.02 * (score(s, i) - score(s, other(i)));
};

/** 相手の手の分布（smart）。相手の側から、こちらを軽い方針と見て各手を流し、見込みの softmax にする。 */
type Dist = { moves: MatchAction[]; cum: number[] };
function moveDistribution(s: MatchState, j: Side, r: Rng): Dist {
  const moves = legalMoves(s, j);
  const vals = moves.map((mo) => {
    let t = 0;
    for (let k = 0; k < K; k++) {
      const mine = greedy(s, other(j), r);
      const s1 = playRound(s, j === 0 ? [mo, mine] : [mine, mo]);
      t += outcome(rollout(s1, r), j);
    }
    return t / K;
  });
  const top = Math.max(...vals);
  const w = vals.map((v) => Math.exp((v - top) / TEMP));
  const sum = w.reduce((a, b) => a + b, 0);
  let acc = 0;
  return { moves, cum: w.map((x) => (acc += x / sum)) };
}
function sampleDist(d: Dist, r: Rng): MatchAction {
  const x = r.next();
  const k = d.cum.findIndex((c) => x < c);
  return d.moves[k < 0 ? d.moves.length - 1 : k]!;
}

/** 自分の手を、相手の手を k 回引いて流した結果で選ぶ。oppDist は smart のときの相手の手の分布。 */
function decide(s: MatchState, i: Side, r: Rng, oppDist: Dist | null = null): MatchAction {
  const moves = legalMoves(s, i);
  let best = moves[0]!;
  let bv = -Infinity;
  for (const m of moves) {
    let t = 0;
    for (let k = 0; k < K; k++) {
      const om = oppDist ? sampleDist(oppDist, r) : opponentGuess(s, other(i), r);
      const s1 = playRound(s, i === 0 ? [m, om] : [om, m]);
      t += outcome(rollout(s1, r), i);
    }
    if (t > bv) [best, bv] = [m, t];
  }
  return best;
}

// ---- ドラフトとデッキ ----

const BASE_STATE = initMatch([[], []]);
/** 札の一律の値打ち（ドラフトとデッキ選び）。ラウンド 2 の何もない局面で出したときの軽い見積もり。 */
const RATING = new Map<number, number>(
  CARDS.map((c) => {
    const s = { ...BASE_STATE, round: 2, p: [{ ...BASE_STATE.p[0], res: { A: 3, B: 3, C: 4 } }, BASE_STATE.p[1]] } as MatchState;
    return [c.id, quickValue(s, 0, { type: "play", card: c.id })];
  }),
);
const dirOf = (id: number): Direction | null => directionOf(card(id).code);

function synergy(pool: number[], id: number): number {
  const d = dirOf(id);
  if (!d) return 0;
  return 0.5 * pool.filter((x) => dirOf(x) === d).length;
}

/** lane のドラフトで、席ごとに割り当てた方向。 */
let lanes: Direction[] = [];

function draftPick(pool: number[], pack: number[], r: Rng, lane: Direction | null = null): number {
  if (DRAFT === "random") return pick(pack, r);
  if (DRAFT === "lane") {
    const mine = pack.filter((id) => dirOf(id) === lane);
    return pick(mine.length > 0 ? mine : pack, r);
  }
  let best = pack[0]!;
  let bv = -Infinity;
  for (const id of pack) {
    const v = RATING.get(id)! + synergy(pool, id) + r.next() * 0.5;
    if (v > bv) [best, bv] = [id, v];
  }
  return best;
}

function chooseDeck(pool: number[], r: Rng, lane: Direction | null = null): number[] {
  // 乱数・lane のドラフトでは、デッキも見積もりを使わずに選ぶ（bot の見積もりの偏りを入れないため）
  if (DRAFT === "random" || DRAFT === "lane") {
    const xs = [...pool];
    for (let i = xs.length - 1; i > 0; i--) {
      const j = r.int(i + 1);
      [xs[i], xs[j]] = [xs[j]!, xs[i]!];
    }
    if (DRAFT === "lane") xs.sort((a, b) => Number(dirOf(b) === lane) - Number(dirOf(a) === lane));
    return xs.slice(0, 7);
  }
  const deck: number[] = [];
  const rest = [...pool];
  while (deck.length < 7) {
    let bi = 0;
    let bv = -Infinity;
    rest.forEach((id, k) => {
      const v = RATING.get(id)! + synergy(deck, id) + r.next() * 0.3;
      if (v > bv) [bi, bv] = [k, v];
    });
    deck.push(rest.splice(bi, 1)[0]!);
  }
  return deck;
}

function draft(r: Rng): number[][] {
  const ids = CARDS.map((c) => c.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = r.int(i + 1);
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
  }
  const pools: number[][] = Array.from({ length: PLAYERS }, () => []);
  for (let packNo = 0; packNo < 2; packNo++) {
    let packs = Array.from({ length: PLAYERS }, (_, p) => ids.splice(0, PACK));
    while (packs[0]!.length > 0) {
      packs.forEach((pk, p) => {
        const id = pk.length === 1 ? pk[0]! : draftPick(pools[p]!, pk, r, lanes[p] ?? null);
        pools[p]!.push(id);
        pk.splice(pk.indexOf(id), 1);
      });
      // 1 パック目は席順、2 パック目は逆向き
      packs = packs.map((_, p) => packs[(p + (packNo === 0 ? PLAYERS - 1 : 1)) % PLAYERS]!);
    }
  }
  return pools;
}

// ---- 集計 ----

interface Tally {
  games: number;
  wins: number;
}
const add = (m: Map<string, Tally>, k: string, w: number) => {
  const t = m.get(k) ?? { games: 0, wins: 0 };
  t.games++;
  t.wins += w;
  m.set(k, t);
};
const byCard = new Map<string, Tally>();
const playedCount = new Map<string, number>();
const byDir = new Map<string, Tally>();
const matchup = new Map<string, Tally>();
let passes = 0;
let actions = 0;
let scoreSum = 0;
let winScoreSum = 0;
let matches = 0;
let draws = 0;

function playMatch(decks: [number[], number[]], r: Rng): MatchState {
  let s = initMatch(decks);
  while (!s.over) {
    const smart = OPP === "smart";
    const a = decide(s, 0, r, smart ? moveDistribution(s, 1, r) : null);
    const b = decide(s, 1, r, smart ? moveDistribution(s, 0, r) : null);
    for (const m of [a, b]) {
      actions++;
      if (m.type === "pass") passes++;
      else playedCount.set(card(m.card).code, (playedCount.get(card(m.card).code) ?? 0) + 1);
    }
    s = playRound(s, [a, b]);
  }
  return s;
}

const PAIRINGS: [number, number][][] = [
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
];

const t0 = Date.now();
for (let l = 0; l < LEAGUES; l++) {
  const r = createRng(`${SEED}:${l}`);
  lanes = Array.from({ length: PLAYERS }, () => DIRECTIONS[r.int(DIRECTIONS.length)]!);
  const pools = draft(r);
  for (const round of PAIRINGS) {
    for (const [x, y] of round) {
      const decks: [number[], number[]] = [chooseDeck(pools[x]!, r, lanes[x] ?? null), chooseDeck(pools[y]!, r, lanes[y] ?? null)];
      const s = playMatch(decks, r);
      const w = winner(s);
      matches++;
      if (w === null) draws++;
      const dirs = decks.map((d) => leaning(d.map((id) => card(id).code)));
      for (const side of [0, 1] as Side[]) {
        const res = w === null ? 0.5 : w === side ? 1 : 0;
        for (const id of decks[side]!) add(byCard, card(id).code, res);
        add(byDir, dirs[side] ?? "none", res);
        add(matchup, `${dirs[side] ?? "none"}>${dirs[other(side)] ?? "none"}`, res);
        scoreSum += score(s, side);
      }
      winScoreSum += Math.max(score(s, 0), score(s, 1));
    }
  }
}

const pct = (t: Tally) => (100 * t.wins) / t.games;
const fmt = (x: number) => (x >= 0 ? "+" : "") + x.toFixed(1);
console.log(`leagues ${LEAGUES}, matches ${matches}, opp=${OPP}, k=${K}, draft=${DRAFT}, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log(`pass rate ${((100 * passes) / actions).toFixed(1)}%, avg score ${(scoreSum / (2 * matches)).toFixed(2)}, avg winner score ${(winScoreSum / matches).toFixed(2)}, draws ${((100 * draws) / matches).toFixed(1)}%`);

console.log("\n# direction (deck leaning: 3+ cards)");
for (const d of [...DIRECTIONS, "none"] as const) {
  const t = byDir.get(d);
  if (t) console.log(`${(d === "none" ? "none" : DIRECTION_LABEL[d]).padEnd(6)} ${String(t.games).padStart(6)} games  ${fmt(pct(t) - 50)}pt`);
}
console.log("\n# matchup (row vs column, row's win rate - 50)");
const ds = [...DIRECTIONS, "none"] as const;
console.log("".padEnd(8) + ds.map((d) => (d === "none" ? "none" : DIRECTION_LABEL[d]).padStart(8)).join(""));
for (const a of ds) {
  const row = ds.map((b) => {
    const t = matchup.get(`${a}>${b}`);
    return (t && t.games >= 30 ? fmt(pct(t) - 50) : "·").padStart(8);
  });
  console.log((a === "none" ? "none" : DIRECTION_LABEL[a]).padEnd(8) + row.join(""));
}

console.log("\n# groups (row vs column, row's win rate - 50)");
console.log("".padEnd(8) + GROUPS.map((g) => GROUP_LABEL[g].padStart(8)).join(""));
for (const ga of GROUPS) {
  const row = GROUPS.map((gb) => {
    const t = { games: 0, wins: 0 };
    for (const a of DIRECTIONS) {
      for (const b of DIRECTIONS) {
        if (GROUP_OF[a] !== ga || GROUP_OF[b] !== gb) continue;
        const x = matchup.get(`${a}>${b}`);
        if (x) {
          t.games += x.games;
          t.wins += x.wins;
        }
      }
    }
    return (t.games >= 30 ? fmt(pct(t) - 50) : "·").padStart(8);
  });
  console.log(GROUP_LABEL[ga].padEnd(8) + row.join(""));
}

console.log("\n# cards (win rate of decks containing the card - 50; played per deck appearance)");
const rows = [...byCard.entries()].map(([code, t]) => ({ code, t, d: pct(t) - 50, played: (playedCount.get(code) ?? 0) / t.games }));
rows.sort((a, b) => b.d - a.d);
for (const x of rows) console.log(`${x.code.padEnd(5)} ${String(x.t.games).padStart(6)}  ${fmt(x.d).padStart(6)}pt  played ${x.played.toFixed(2)}`);
const unseen = CARDS.filter((c: Card) => !byCard.has(c.code)).map((c) => c.code);
if (unseen.length > 0) console.log(`never in a deck: ${unseen.join(", ")}`);
