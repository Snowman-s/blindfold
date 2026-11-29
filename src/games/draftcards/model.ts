/**
 * draftcards v2 のカードの内部表現（IR）。公開するのは text.ts がここから作る英文で、IR そのものは配らない。
 * IR を閉じた集合のデータにしておくのは、英文の生成・構造のテスト・シミュレーター・練習相手の見積もりが
 * どれも同じ IR を読むため（クロージャにすると読めない）。
 * 設計は claude_doc/draftcards-cardfile.md（手元の設計書）。
 */

export const RESOURCES = ["A", "B", "C"] as const;
export type Res = (typeof RESOURCES)[number];
/** 点になるリソース。C は払うだけ。 */
export type ScoreRes = "A" | "B";

/** 将来、段を足せるように 2 値（boolean）にはしない。 */
export const SPEEDS = ["fast", "normal"] as const;
export type Speed = (typeof SPEEDS)[number];

/** ルールの札が曲げるつまみ。1 つの値につき、場に 1 枚まで。 */
export const BENDS = ["income", "pass", "cost", "score", "hand", "protect", "leave", "attack", "roundEnd"] as const;
export type Bends = (typeof BENDS)[number];

export type Cost = Partial<Record<Res, number>>;

/** 札の持ち主から見た相手。 */
export type Who = "you" | "opponent";

/** 数える値。条件に使う語の一覧（設計書 3 節の 9 種類）に収まるものだけ。 */
export type Counter = "yourFieldCards" | "opponentFieldCards" | "cAfterPaying" | "roundsLeftIncludingThis";

export type Amount = number | { per: Counter; times: number; plus?: number; max?: number };

export type Cond =
  | { c: "opponentPassed" }
  | { c: "bothPassed" }
  | { c: "youPassedPrev" }
  | { c: "youPlayedCostAtLeastPrev"; n: number }
  | { c: "youPlayedRulePrev" }
  | { c: "opponentPlayedCostAtLeast"; n: number }
  | { c: "opponentPlayedFast" }
  | { c: "opponentPlayedRule" }
  | { c: "opponentPlayedCard" }
  /** 両者が札を出し、相手の札の費用の合計の方が大きい。 */
  | { c: "opponentPlayedCostlier" }
  | { c: "youAreProtected" }
  | { c: "protectionStopped" }
  | { c: "playedByOpponentMadeYouLose" }
  | { c: "opponentChangedYou" }
  | { c: "lostToOpponentPrev" }
  | { c: "cardLeftYourFieldPrev" }
  | { c: "opponentHasMore"; res: Res }
  | { c: "opponentHasLess"; res: Res }
  | { c: "opponentHasAtLeast"; res: Res; n: number }
  | { c: "lastRound" }
  | { c: "fieldCount"; n: number }
  | { c: "fieldCardWithRoundsLeft"; n: number }
  | { c: "not"; cond: Cond };

export type Op =
  /** who のリソースが増える。 */
  | { op: "get"; who: Who; res: Res; n: Amount }
  /** who のリソースが減る。smaller は A と B の少ない方（同じなら両方）。 */
  | { op: "lose"; who: Who; res: Res | "smaller"; n: Amount }
  /** 相手から取る（相手が実際に失った分だけ得る）。 */
  | { op: "take"; res: Res; n: number }
  /** このラウンドのあいだ守られる。 */
  | { op: "protect" }
  /** 相手のこのラウンドの普通の札の費用を上げる。払えなければ何もせず手札に戻る。 */
  | { op: "costUp"; n: number }
  /** 相手のこのラウンドの普通の札を打ち消し、手札に戻す。 */
  | { op: "counter"; kind: "oneShot" | "rule" }
  /** 選んだ相手の場の札を去らせる。onlyTimed は期限のある札だけ。 */
  | { op: "remove"; onlyTimed: boolean }
  /** 選んだ相手の場の札を、次のラウンドの終わりまで止める。 */
  | { op: "suppress" }
  /** 後で起きる効果。 */
  | { op: "later"; at: "nextRoundStart" | "endOfRound"; ops: Op[] }
  /** このラウンドに相手の札で失った分を取り返す（ラウンドの終わりに使う）。 */
  | { op: "getBack" }
  /** 試合の終わりの点を上げる。 */
  | { op: "scoreBonus"; n: number }
  | { op: "if"; cond: Cond; then: Op[]; else?: Op[] }
  /** C をすべて失い、失った C（max まで数える）につき perC の A と、plus の A を得る。 */
  | { op: "drainC"; perC: number; max: number; plus: number };

/** ルール。bends ごとに型を分ける（1 枚 1 つまみ）。 */
export type Rule =
  | { k: "income.more"; n: number }
  | { k: "income.instead"; get: Partial<Record<Res, number>> }
  | { k: "income.perField" }
  | { k: "income.share"; you: number; opponent: number }
  /** 相手の毎ラウンドの収入を減らす（相手の収入の後に、相手が C を失う）。 */
  | { k: "income.opponentLess"; n: number }
  | { k: "pass.also"; get: Partial<Record<Res, number>> }
  | { k: "pass.instead"; get: Partial<Record<ScoreRes, number>> }
  | { k: "pass.aPerField" }
  | { k: "pass.drainRich"; atLeast: number; n: number }
  | { k: "pass.bonusIfOpponentPlays"; get: Partial<Record<ScoreRes, number>> }
  | { k: "cost.less"; n: number; atLeast?: number }
  | { k: "cost.partialC" }
  | { k: "cost.trade"; lessC: number; moreA: number }
  | { k: "score.perField" }
  | { k: "score.aVsBPlusC" }
  | { k: "score.perHeavy"; atLeast: number }
  | { k: "score.perStoppedRound"; max: number }
  | { k: "hand.highestCostA" }
  | { k: "hand.freeCheapest" }
  | { k: "hand.sameBends"; get: Partial<Record<ScoreRes, number>> }
  | { k: "protect.whenPass" }
  | { k: "protect.cap"; n: number }
  | { k: "protect.always" }
  | { k: "protect.fromFast" }
  /** 費用の合計が atMost 以下の相手の札から守られる。 */
  | { k: "protect.fromCheap"; atMost: number }
  | { k: "protect.hidePass" }
  | { k: "roundEnd"; cond: Cond; ops: Op[] }
  | { k: "leave.another"; ops: Op[] }
  | { k: "leave.extend" }
  /** 期限が切れて自分の場の札が去ったとき。 */
  | { k: "leave.expired"; ops: Op[] }
  | { k: "attack.more"; n: number }
  | { k: "attack.getC"; n: number }
  | { k: "attack.ignoreProtect" };

export type RuleKind = Rule["k"];
/** ルールの種類がどのつまみに属するか（`bends` と一致することをテストで確かめる）。 */
export const bendsOf = (r: Rule): Bends => r.k.split(".")[0] as Bends;

interface CardBase {
  /** 公開する番号。v1 の 1〜60 は再利用しない（docs で「公開した id は再利用しない」と約束している）。 */
  id: number;
  /** 設計書のコード（FA01 など）。公開しない。 */
  code: string;
  cost: Cost;
  speed: Speed;
  chooses: "none" | "card";
  /** 解決したときの効果。ルールの札では「入ったときの効果」。 */
  resolves: Op[];
}

export interface RuleCard extends CardBase {
  kind: "rule";
  bends: Bends;
  /** 入った次のラウンドから数えて場にあるラウンド数。null は期限なし。 */
  stay: number | null;
  rule: Rule;
}

export interface OneShotCard extends CardBase {
  kind: "oneShot";
}

export type Card = RuleCard | OneShotCard;

export const totalCost = (c: Card): number => RESOURCES.reduce((t, k) => t + (c.cost[k] ?? 0), 0);
