import type { Rng } from "../../lib/rng";
import { CARDS } from "./cards";
import { card, effectiveCost, initMatch, legalMoves, type MatchAction, type MatchState, playRound, ROUNDS, score, type Side, winner } from "./match";
import { type Op, RESOURCES } from "./model";

/**
 * draftcards v2 の軽い見積もり。練習相手（practiceAction）と、釣り合いのシミュレーター（scripts/draftcards2-sim.ts）が使う。
 * 練習相手は Workers の CPU 時間（1 回の呼び出しで 10 ms を全員で分ける）に収まる必要があるので、流すのは 1 手につき 1 本だけ（decide）。
 */

/** 効果の、自分のリソースへのおおよその増減（相手への効果は割り引いて自分の得に数える）。 */
export function roughGain(s: MatchState, i: Side, ops: Op[], out: { A: number; B: number; C: number; extra: number }) {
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
export function quickValue(s: MatchState, i: Side, m: MatchAction): number {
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

/** quickValue がいちばん高い手（小さな乱数で揺らす）。 */
export function greedy(s: MatchState, i: Side, r: Rng): MatchAction {
  const moves = legalMoves(s, i);
  let best = moves[0]!;
  let bv = -Infinity;
  for (const m of moves) {
    const v = quickValue(s, i, m) + r.next() * 0.2;
    if (v > bv) [best, bv] = [m, v];
  }
  return best;
}

/** 両者が greedy で最後まで流す。 */
export function rollout(s0: MatchState, r: Rng): MatchState {
  let s = s0;
  while (!s.over) s = playRound(s, [greedy(s, 0, r), greedy(s, 1, r)]);
  return s;
}

/** 勝ちを 1、引き分けを 0.5 とし、点差を少し足した見込み。 */
export function outcome(s: MatchState, i: Side): number {
  const w = winner(s);
  const j: Side = i === 0 ? 1 : 0;
  return (w === null ? 0.5 : w === i ? 1 : 0) + 0.02 * (score(s, i) - score(s, j));
}

/**
 * 練習相手の試合の手。自分の手ごとに、相手の手を greedy で 1 つ引き、残りを greedy で流した見込みで選ぶ。
 * greedy だけで選ぶとルールの札を出し続ける（ルールの札の入ったときの効果と上乗せが大きい）ので、流した結果で比べる。
 * 1 手につき 1 本だけ流す（1 人 1 ms ほど。4 人戦で 3 人が続けて選んでも 10 ms に収まる）。
 */
export function decide(s: MatchState, i: Side, r: Rng): MatchAction {
  const moves = legalMoves(s, i);
  let best = moves[0]!;
  let bv = -Infinity;
  for (const m of moves) {
    const om = greedy(s, i === 0 ? 1 : 0, r);
    const s1 = playRound(s, i === 0 ? [m, om] : [om, m]);
    const v = outcome(rollout(s1, r), i) + r.next() * 0.01;
    if (v > bv) [best, bv] = [m, v];
  }
  return best;
}

const BASE_STATE = initMatch([[], []]);
/** 札の一律の値打ち（ドラフトとデッキ選び）。ラウンド 2 の何もない局面で出したときの軽い見積もり。 */
export const RATING: ReadonlyMap<number, number> = new Map<number, number>(
  CARDS.map((c) => {
    const s = { ...BASE_STATE, round: 2, p: [{ ...BASE_STATE.p[0], res: { A: 3, B: 3, C: 4 } }, BASE_STATE.p[1]] } as MatchState;
    return [c.id, quickValue(s, 0, { type: "play", card: c.id })];
  }),
);
