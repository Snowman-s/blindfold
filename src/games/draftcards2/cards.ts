import type { Amount, Bends, Card, Cond, Cost, Op, Res, Rule, RuleCard, OneShotCard, Speed } from "./model";

/**
 * draftcards v2 の catalog。コードは設計書（claude_doc/draftcards-cardfile.md）のもの。
 * id は 101 から。v1 の 1〜60 は公開済みなので再利用しない。一度割り当てた id は、札を削っても詰めない。
 */

const get = (res: Res, n: Amount): Op => ({ op: "get", who: "you", res, n });
const oppGets = (res: Res, n: Amount): Op => ({ op: "get", who: "opponent", res, n });
const lose = (res: Res | "smaller", n: Amount): Op => ({ op: "lose", who: "opponent", res, n });
const selfLose = (res: Res, n: Amount): Op => ({ op: "lose", who: "you", res, n });
const iff = (cond: Cond, then: Op[], otherwise?: Op[]): Op => (otherwise ? { op: "if", cond, then, else: otherwise } : { op: "if", cond, then });
/**
 * ルールの札の入ったときの効果。燃料の 1 C の札と同じ 2 点。
 * パスと同じ 1 点だと、同じ 1 手で燃料を出す方が得だった（シミュレーション 1 回目でルールの札は平均 −5pt。+1 C でも変わらなかった）。
 */
const ENTER_AB: Op[] = [get("A", 2), get("B", 2)];

function rule(id: number, code: string, cost: Cost, bends: Bends, stay: number | null, resolves: Op[], r: Rule): RuleCard {
  return { id, code, kind: "rule", cost, speed: "normal", chooses: "none", bends, stay, resolves, rule: r };
}
function shot(id: number, code: string, cost: Cost, resolves: Op[], opts: { speed?: Speed; chooses?: "card" } = {}): OneShotCard {
  return { id, code, kind: "oneShot", cost, speed: opts.speed ?? "normal", chooses: opts.chooses ?? "none", resolves };
}

const RULES: RuleCard[] = [
  // pass
  rule(101, "RP01", {}, "pass", null, ENTER_AB, { k: "pass.also", get: { C: 1 } }),
  rule(102, "RP03", {}, "pass", 3, ENTER_AB, { k: "pass.instead", get: { A: 2, B: 2 } }),
  rule(103, "RP04", { C: 1 }, "pass", null, ENTER_AB, { k: "pass.aPerField" }),
  // 104 RP06 は保留（パスの割合が 11〜16% で、パスのたびに効くルールが働かない。id は詰めない）
  rule(105, "RP08", {}, "pass", null, ENTER_AB, { k: "pass.bonusIfOpponentPlays", get: { A: 1, B: 1 } }),
  // hand
  rule(106, "RH01", { C: 3 }, "hand", null, ENTER_AB, { k: "hand.highestCostA" }),
  rule(107, "RH04", { C: 3 }, "hand", null, ENTER_AB, { k: "hand.freeCheapest" }),
  rule(108, "RH06", { C: 2 }, "hand", null, ENTER_AB, { k: "hand.sameBends", get: { B: 2 } }),
  // score
  rule(109, "RS01", { C: 1 }, "score", null, [], { k: "score.perField" }),
  rule(110, "RS03", { B: 1 }, "score", null, [get("C", 3)], { k: "score.aVsBPlusC" }),
  rule(111, "RS04", { C: 1 }, "score", null, ENTER_AB, { k: "score.perHeavy", atLeast: 3 }),
  rule(112, "RS05", { C: 1 }, "score", null, ENTER_AB, { k: "score.perStoppedRound", max: 2 }),
  // protect
  rule(113, "RG01", {}, "protect", null, ENTER_AB, { k: "protect.whenPass" }),
  rule(114, "RG03", { C: 1 }, "protect", null, ENTER_AB, { k: "protect.cap", n: 2 }),
  rule(115, "RG04", { C: 1 }, "protect", 1, ENTER_AB, { k: "protect.always" }),
  rule(116, "RG05", {}, "protect", null, ENTER_AB, { k: "protect.fromFast" }),
  rule(117, "RG07", {}, "protect", null, ENTER_AB, { k: "protect.hidePass" }),
  // roundEnd
  rule(118, "RR01", { C: 1 }, "roundEnd", null, ENTER_AB, { k: "roundEnd", cond: { c: "opponentPlayedCostAtLeast", n: 3 }, ops: [get("B", 2)] }),
  rule(119, "RR02", {}, "roundEnd", null, ENTER_AB, { k: "roundEnd", cond: { c: "opponentPlayedFast" }, ops: [get("A", 3)] }),
  rule(120, "RR03", { C: 1 }, "roundEnd", null, ENTER_AB, { k: "roundEnd", cond: { c: "playedByOpponentMadeYouLose" }, ops: [lose("C", 1)] }),
  rule(121, "RR04", { C: 3 }, "roundEnd", null, ENTER_AB, { k: "roundEnd", cond: { c: "opponentPlayedCostlier" }, ops: [get("B", 2)] }),
  rule(122, "RR05", { C: 3 }, "roundEnd", null, ENTER_AB, { k: "roundEnd", cond: { c: "opponentPlayedRule" }, ops: [get("A", 1)] }),
  rule(123, "RR06", {}, "roundEnd", null, ENTER_AB, { k: "roundEnd", cond: { c: "protectionStopped" }, ops: [get("B", 3)] }),
  // leave
  rule(124, "RL01", { C: 2 }, "leave", null, ENTER_AB, { k: "leave.another", ops: [get("B", 2)] }),
  rule(125, "RL02", { C: 1 }, "leave", null, ENTER_AB, { k: "leave.extend" }),
  // attack
  rule(126, "RA01", {}, "attack", null, ENTER_AB, { k: "attack.more", n: 1 }),
  rule(127, "RA02", {}, "attack", null, ENTER_AB, { k: "attack.getC", n: 1 }),
  rule(128, "RA03", { C: 2 }, "attack", null, ENTER_AB, { k: "attack.ignoreProtect" }),
  // cost
  rule(129, "RC01", {}, "cost", 3, ENTER_AB, { k: "cost.less", n: 1 }),
  rule(130, "RC03", { C: 1 }, "cost", null, ENTER_AB, { k: "cost.less", n: 2, atLeast: 3 }),
  rule(131, "RC04", {}, "cost", 1, ENTER_AB, { k: "cost.partialC" }),
  // 132 RC07 は保留（出された割合 0.05〜0.09。id は詰めない）
  // income
  rule(133, "RI01", {}, "income", 3, ENTER_AB, { k: "income.more", n: 1 }),
  rule(134, "RI02", { C: 2 }, "income", 2, ENTER_AB, { k: "income.instead", get: { A: 1 } }),
  rule(135, "RI03", {}, "income", 2, ENTER_AB, { k: "income.instead", get: { C: 3 } }),
  rule(136, "RI04", { C: 1 }, "income", null, ENTER_AB, { k: "income.perField" }),
  rule(137, "RI06", {}, "income", null, ENTER_AB, { k: "income.share", you: 2, opponent: 1 }),
];

const fast = { speed: "fast" } as const;
const target = { chooses: "card" } as const;

const ONE_SHOTS: OneShotCard[] = [
  // XP
  shot(138, "XP01", { C: 1 }, [{ op: "protect" }, get("A", 2), get("B", 2)], fast),
  shot(139, "XP02", { C: 1 }, [{ op: "protect" }, get("A", 1), get("B", 2), { op: "later", at: "endOfRound", ops: [iff({ c: "protectionStopped" }, [get("A", 4)])] }], fast),
  shot(140, "XP03", { C: 1 }, [get("A", 2), get("B", 2), { op: "later", at: "endOfRound", ops: [{ op: "getBack" }] }]),
  shot(141, "XP04", { C: 1 }, [get("A", 1), get("B", 1), { op: "costUp", n: 2 }], fast),
  shot(142, "XP05", { C: 2 }, [get("A", 1), get("B", 1), { op: "counter", kind: "oneShot" }], fast),
  shot(143, "XP06", { C: 1 }, [iff({ c: "opponentPlayedCostAtLeast", n: 3 }, [get("A", 6)], [get("A", 4)])]),
  shot(144, "XP07", { C: 1 }, [get("A", 1), get("B", 1), { op: "counter", kind: "rule" }], fast),
  shot(145, "XP08", { C: 1 }, [get("A", 2), get("B", 2), iff({ c: "opponentPassed" }, [lose("B", 2)])]),
  // XT
  shot(146, "XT02", { C: 1 }, [{ op: "take", res: "A", n: 3 }]),
  shot(147, "XT03", { C: 2 }, [{ op: "take", res: "B", n: 2 }, get("A", 1)]),
  shot(148, "XT04", { C: 1 }, [lose("C", 3), get("B", 1)], fast),
  shot(149, "XT05", { C: 1 }, [lose("smaller", 3)]),
  shot(150, "XT06", { C: 1 }, [iff({ c: "opponentHasMore", res: "A" }, [{ op: "take", res: "A", n: 3 }], [get("A", 2)])]),
  shot(151, "XT07", { C: 1 }, [get("A", 2), get("B", 1), lose("C", 1), { op: "later", at: "nextRoundStart", ops: [lose("C", 1)] }]),
  shot(152, "XT08", { C: 1 }, [lose("A", 4), get("A", 1), oppGets("B", 1)]),
  // XR
  shot(153, "XR01", { C: 1 }, [{ op: "remove", onlyTimed: false }, get("A", 2), get("B", 2)], target),
  shot(154, "XR02", { C: 1 }, [{ op: "remove", onlyTimed: true }, { op: "suppress" }, get("A", 2), get("B", 2)], target),
  shot(155, "XR03", { C: 1 }, [{ op: "remove", onlyTimed: false }, get("A", 4)], target),
  shot(156, "XR04", { C: 1 }, [{ op: "suppress" }, get("A", 2), get("B", 2)], target),
  // FA
  shot(157, "FA01", { C: 1 }, [get("A", 4)]),
  shot(158, "FA06", { C: 4 }, [get("A", 10)]),
  shot(159, "FA08", {}, [iff({ c: "cardLeftYourFieldPrev" }, [get("A", 6)], [get("A", 4)])]),
  shot(160, "FA09", { C: 2 }, [get("A", { per: "cAfterPaying", times: 1, max: 3, plus: 4 })]),
  shot(161, "FA10", {}, [{ op: "drainC", perC: 2, max: 4, plus: 2 }]),
  shot(162, "FA11", { C: 1 }, [iff({ c: "youPlayedCostAtLeastPrev", n: 3 }, [get("A", 6)], [get("A", 4)])]),
  shot(163, "FA12", {}, [get("A", 5), selfLose("B", 1)]),
  shot(164, "FA14", { C: 1 }, [iff({ c: "opponentHasLess", res: "B" }, [get("A", 6)], [get("A", 4)])]),
  shot(165, "FA15", { C: 2 }, [iff({ c: "opponentHasMore", res: "A" }, [get("A", 7)], [get("A", 5)])]),
  shot(166, "FA17", {}, [iff({ c: "opponentPlayedFast" }, [get("A", 6)], [get("A", 4)])]),
  shot(167, "FA18", { C: 1 }, [iff({ c: "youPassedPrev" }, [get("A", 6)], [get("A", 4)])]),
  shot(168, "FA19", { C: 2 }, [get("A", 3), { op: "later", at: "nextRoundStart", ops: [get("A", 3)] }]),
  // FB
  shot(169, "FB03", { C: 1 }, [get("B", 4)]),
  shot(170, "FB06", { C: 4 }, [get("B", 7)]),
  shot(171, "FB07", { C: 1 }, [get("B", { per: "yourFieldCards", times: 2, plus: 2 })]),
  shot(172, "FB09", { C: 2 }, [get("B", { per: "roundsLeftIncludingThis", times: 1 })]),
  shot(173, "FB12", { C: 1 }, [lose("B", 2), get("B", 2)]),
  shot(174, "FB14", { C: 1 }, [get("B", 4), { op: "later", at: "endOfRound", ops: [iff({ c: "playedByOpponentMadeYouLose" }, [get("B", 3)])] }]),
  shot(175, "FB16", { C: 2 }, [iff({ c: "youPlayedRulePrev" }, [get("B", 5)], [get("B", 4)])]),
  shot(176, "FB21", { C: 1 }, [get("B", 3), iff({ c: "opponentHasMore", res: "B" }, [get("B", 2)])]),
  shot(177, "FB23", { C: 1 }, [iff({ c: "lostToOpponentPrev" }, [get("B", 6)], [get("B", 4)])]),
  shot(178, "FB25", { C: 1 }, [iff({ c: "opponentPlayedRule" }, [get("B", 5)], [get("B", 4)])]),
  shot(179, "FB26", { C: 1 }, [get("B", 4), iff({ c: "fieldCardWithRoundsLeft", n: 1 }, [get("B", 2)])]),
  // FH・FK
  shot(180, "FH01", { C: 1 }, [get("A", { per: "yourFieldCards", times: 2, plus: 3 })]),
  shot(181, "FH02", { C: 2 }, [get("B", 4), iff({ c: "lastRound" }, [get("B", 2)])]),
  shot(182, "FH04", { C: 2 }, [get("A", { per: "opponentFieldCards", times: 2, plus: 3 })]),
  shot(183, "FK03", { C: 3, A: 1 }, [get("A", 3), get("B", 3)]),
  shot(184, "FK04", { C: 4 }, [get("A", 3), get("B", 3)]),
  shot(185, "FK05", {}, [{ op: "scoreBonus", n: 2 }]),
];

/** catalog を 90 枚以上にするために足した札（2026-11-26）。薄かった「削る > 重く回す」と重く回すの見返りを埋める。 */
const ADDED: Card[] = [
  rule(186, "RI07", { C: 2 }, "income", 3, ENTER_AB, { k: "income.opponentLess", n: 1 }),
  shot(187, "XT09", { C: 1 }, [get("A", 1), get("B", 1), iff({ c: "opponentHasAtLeast", res: "C", n: 3 }, [lose("C", 2)], [lose("C", 1)])], fast),
  shot(188, "XT10", { C: 1 }, [{ op: "take", res: "A", n: 1 }, { op: "take", res: "B", n: 1 }, lose("C", 1)]),
  shot(189, "FK06", { C: 6 }, [get("A", 4), get("B", 4)]),
  shot(190, "FA20", { C: 3 }, [get("A", 4), get("A", { per: "cAfterPaying", times: 1, max: 2 }), get("B", { per: "cAfterPaying", times: 1, max: 2 })]),
  rule(191, "RC08", { C: 1 }, "cost", 1, ENTER_AB, { k: "cost.less", n: 2 }),
  rule(192, "RL03", { C: 1 }, "leave", null, ENTER_AB, { k: "leave.expired", ops: [get("A", 3)] }),
  shot(193, "XR05", {}, [{ op: "remove", onlyTimed: false }, get("A", 2), get("B", 2), oppGets("C", 2)], target),
  rule(194, "RG08", { C: 1 }, "protect", null, ENTER_AB, { k: "protect.fromCheap", atMost: 2 }),
];

export const CARDS: Card[] = [...RULES, ...ONE_SHOTS, ...ADDED];
