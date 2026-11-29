import { CARDS } from "./cards";
import { type Amount, type Card, type Cond, type Op, RESOURCES, type Res, type Rule, type RuleCard, totalCost } from "./model";

/**
 * draftcards v2 の 1 対 1 の試合（5 ラウンド）。ドラフトとリーグはこの外側で扱う。
 * 純粋関数で、状態は JSON にできる形だけを持つ。
 * 解決の時点の規則は設計書（claude_doc/draftcards-cardfile.md）の 1 節と 3 節。
 */

export const ROUNDS = 5;
export const FIELD_LIMIT = 3;
export const START: Record<Res, number> = { A: 1, B: 1, C: 2 };
export const INCOME_C = 1;
export const PASS_GET = { A: 1, B: 1 } as const;

export type Side = 0 | 1;
export type MatchAction = { type: "pass" } | { type: "play"; card: number; target?: number };

export interface FieldCard {
  id: number;
  /** 期限の残り。null は期限なし。入ったラウンドの後、ラウンドの終わりごとに 1 減り、0 で去る。 */
  roundsLeft: number | null;
  entered: number;
  /** このラウンド番号の終わりまで止まっている（XR04）。 */
  suppressedUntil: number | null;
}

export interface PlayerState {
  res: Record<Res, number>;
  hand: number[];
  field: FieldCard[];
  scoreBonus: number;
  /** 試合中に出すと決めた、費用の合計が 3 以上の札の数（RS04）。 */
  heavyPlayed: number;
  /** 守りが相手の札を止めたラウンドの数（RS05）。 */
  stoppedRounds: number;
}

/** そのラウンドに起きたことの記録。条件（前のラウンド・このラウンド）が読む。 */
export interface RoundRecord {
  passed: boolean;
  played: { id: number; target: number | null } | null;
  /** 打ち消された、または費用を上げられて払えず、手札に戻った。 */
  returned: boolean;
  /** 費用を払えず、何も起きなかった。 */
  unpaid: boolean;
  /** 守りで止めた相手の札（場の札は id、基本の効果は 0）。 */
  stopped: number[];
  /** 相手の札（場の札を含む）の効果で失った量。 */
  lost: Record<Res, number>;
  /** 相手が出した札の効果で失った量の合計（RR03）。 */
  lostToPlayed: number;
  changedByOpponent: boolean;
  leftField: number[];
  /** このラウンド、XP で守られている。 */
  protectedByCard: boolean;
  /** 相手の XP04 で上がる、普通の札の費用。 */
  costUp: number;
  /** 相手の XP05・XP07 で打ち消される札の種類。 */
  counters: ("oneShot" | "rule")[];
}

interface Later {
  owner: Side;
  card: number;
  at: "nextRoundStart" | "endOfRound";
  round: number;
  ops: Op[];
}

export interface MatchState {
  round: number;
  over: boolean;
  p: [PlayerState, PlayerState];
  cur: [RoundRecord, RoundRecord];
  prev: [RoundRecord, RoundRecord] | null;
  later: Later[];
}

// ---- 札 ----

const BY_ID = new Map<number, Card>(CARDS.map((c) => [c.id, c]));
export function card(id: number): Card {
  const c = BY_ID.get(id);
  if (!c) throw new Error(`unknown card #${id}`);
  return c;
}

const other = (i: Side): Side => (i === 0 ? 1 : 0);
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const zero = (): Record<Res, number> => ({ A: 0, B: 0, C: 0 });

function emptyRecord(): RoundRecord {
  return {
    passed: false,
    played: null,
    returned: false,
    unpaid: false,
    stopped: [],
    lost: zero(),
    lostToPlayed: 0,
    changedByOpponent: false,
    leftField: [],
    protectedByCard: false,
    costUp: 0,
    counters: [],
  };
}

/** 場で効いているルール（止められていない札だけ）。1 つのつまみに 1 枚なので、種類で引けば 1 つに決まる。 */
function activeRules(s: MatchState, i: Side): { rule: Rule; id: number }[] {
  return s.p[i].field
    .filter((f) => f.suppressedUntil === null || f.suppressedUntil < s.round)
    .map((f) => ({ rule: (card(f.id) as RuleCard).rule, id: f.id }));
}
function ruleOf<K extends Rule["k"]>(s: MatchState, i: Side, k: K): (Extract<Rule, { k: K }> & { id: number }) | null {
  const r = activeRules(s, i).find((x) => x.rule.k === k);
  return r ? { ...(r.rule as Extract<Rule, { k: K }>), id: r.id } : null;
}
const hasRule = (s: MatchState, i: Side, k: Rule["k"]): boolean => ruleOf(s, i, k) !== null;

// ---- 守り ----

/** 変化の出どころ。owner が target と違えば「相手の札」。 */
interface Source {
  owner: Side;
  /** 札の id。基本ルールの効果は 0。 */
  card: number;
  fast: boolean;
  /** 出した札か（場の札・後で起きる効果は false）。RR03 が読む。 */
  played: boolean;
}

function protectedAgainst(s: MatchState, target: Side, src: Source): boolean {
  if (src.owner === target) return false;
  if (hasRule(s, src.owner, "attack.ignoreProtect")) return false;
  if (s.cur[target].protectedByCard) return true;
  if (hasRule(s, target, "protect.always")) return true;
  if (hasRule(s, target, "protect.whenPass") && s.cur[target].passed) return true;
  if (src.fast && hasRule(s, target, "protect.fromFast")) return true;
  const cheap = ruleOf(s, target, "protect.fromCheap");
  if (cheap && src.card !== 0 && totalCost(card(src.card)) <= cheap.atMost) return true;
  return false;
}
/** 条件の「守られている」。速い札だけを止める守り（RG05）は含めない。 */
function isProtected(s: MatchState, i: Side): boolean {
  return (
    s.cur[i].protectedByCard ||
    hasRule(s, i, "protect.always") ||
    (hasRule(s, i, "protect.whenPass") && s.cur[i].passed)
  );
}

// ---- 1 つの段の変化 ----

interface Req {
  target: Side;
  res: Res;
  /** 正なら得る、負なら失う。 */
  delta: number;
  src: Source;
  /** take: 失った分をこの人が得る。 */
  takeBy?: Side;
}

interface StepEffects {
  reqs: Req[];
  protect: Side[];
  costUp: { on: Side; n: number }[];
  counters: { on: Side; kind: "oneShot" | "rule" }[];
  removes: { owner: Side; target: number; onlyTimed: boolean; src: Source }[];
  suppress: { owner: Side; target: number; src: Source }[];
  later: Later[];
  scoreBonus: { on: Side; n: number }[];
}
const emptyEffects = (): StepEffects => ({ reqs: [], protect: [], costUp: [], counters: [], removes: [], suppress: [], later: [], scoreBonus: [] });

/**
 * 1 つの段の変化をまとめて当てる。同じ段の効果は同じ状態から計算してあるので、ここでは当てる順番だけを決める:
 * 失う量は今の値までにとどめ、相手の札の効果を先に、自分の札の効果を後に数える。得る量は失った後に足す。
 */
function applyReqs(s: MatchState, reqs: Req[]) {
  const gains: Req[] = [];
  const attackPaid = new Set<string>();
  for (const target of [0, 1] as Side[]) {
    const losses = reqs.filter((r) => r.target === target && r.delta < 0);
    losses.sort((x, y) => Number(x.src.owner === target) - Number(y.src.owner === target));
    for (const r of losses) {
      const fromOpponent = r.src.owner !== target;
      if (fromOpponent && protectedAgainst(s, target, r.src)) {
        if (!s.cur[target].stopped.includes(r.src.card)) s.cur[target].stopped.push(r.src.card);
        continue;
      }
      let want = -r.delta;
      if (fromOpponent) {
        const cap = ruleOf(s, target, "protect.cap");
        if (cap) want = Math.min(want, Math.max(0, cap.n - s.cur[target].lost[r.res]));
      }
      const amt = Math.min(want, s.p[target].res[r.res]);
      if (amt <= 0) continue;
      s.p[target].res[r.res] -= amt;
      if (fromOpponent) {
        s.cur[target].lost[r.res] += amt;
        if (r.src.played) s.cur[target].lostToPlayed += amt;
        s.cur[target].changedByOpponent = true;
        const getC = ruleOf(s, r.src.owner, "attack.getC");
        const key = `${r.src.owner}:${r.src.card}`;
        if (getC && !attackPaid.has(key)) {
          attackPaid.add(key);
          gains.push({ target: r.src.owner, res: "C", delta: getC.n, src: { ...r.src, owner: r.src.owner } });
        }
      }
      if (r.takeBy !== undefined) gains.push({ target: r.takeBy, res: r.res, delta: amt, src: { ...r.src, owner: r.takeBy } });
    }
  }
  for (const r of [...reqs.filter((x) => x.delta > 0), ...gains]) {
    if (r.src.owner !== r.target && protectedAgainst(s, r.target, r.src)) {
      if (!s.cur[r.target].stopped.includes(r.src.card)) s.cur[r.target].stopped.push(r.src.card);
      continue;
    }
    s.p[r.target].res[r.res] += r.delta;
    if (r.src.owner !== r.target) s.cur[r.target].changedByOpponent = true;
  }
}

// ---- 効果の計算 ----

function amount(s: MatchState, owner: Side, a: Amount): number {
  if (typeof a === "number") return a;
  const base = (() => {
    switch (a.per) {
      case "yourFieldCards":
        return s.p[owner].field.length;
      case "opponentFieldCards":
        return s.p[other(owner)].field.length;
      case "cAfterPaying":
        return s.p[owner].res.C;
      case "roundsLeftIncludingThis":
        return ROUNDS - s.round + 1;
    }
  })();
  const n = (a.max === undefined ? base : Math.min(base, a.max)) * a.times + (a.plus ?? 0);
  return n;
}

/** 相手から見た「パスした」。RG07 を持つ人のパスは、相手の札からは見えない。 */
const passedAsSeenBy = (s: MatchState, who: Side): boolean => s.cur[who].passed && !hasRule(s, who, "protect.hidePass");

function test(s: MatchState, owner: Side, c: Cond): boolean {
  const opp = other(owner);
  const prev = s.prev?.[owner] ?? null;
  const oppPlayed = s.cur[opp].played ? card(s.cur[opp].played.id) : null;
  switch (c.c) {
    case "opponentPassed":
      return passedAsSeenBy(s, opp);
    case "bothPassed":
      return s.cur[owner].passed && passedAsSeenBy(s, opp);
    case "youPassedPrev":
      return prev?.passed ?? false;
    case "youPlayedCostAtLeastPrev":
      return prev?.played ? totalCost(card(prev.played.id)) >= c.n : false;
    case "youPlayedRulePrev":
      return prev?.played ? card(prev.played.id).kind === "rule" : false;
    case "opponentPlayedCostAtLeast":
      return oppPlayed !== null && totalCost(oppPlayed) >= c.n;
    case "opponentPlayedFast":
      return oppPlayed !== null && oppPlayed.speed === "fast";
    case "opponentPlayedRule":
      return oppPlayed !== null && oppPlayed.kind === "rule";
    case "opponentPlayedCard":
      return oppPlayed !== null;
    case "opponentPlayedCostlier": {
      const mine = s.cur[owner].played;
      return oppPlayed !== null && mine !== null && totalCost(oppPlayed) > totalCost(card(mine.id));
    }
    case "youAreProtected":
      return isProtected(s, owner);
    case "protectionStopped":
      return s.cur[owner].stopped.length > 0;
    case "playedByOpponentMadeYouLose":
      return s.cur[owner].lostToPlayed > 0;
    case "opponentChangedYou":
      return s.cur[owner].changedByOpponent;
    case "lostToOpponentPrev":
      return prev !== null && RESOURCES.some((k) => prev.lost[k] > 0);
    case "cardLeftYourFieldPrev":
      return prev !== null && prev.leftField.length > 0;
    case "opponentHasMore":
      return s.p[opp].res[c.res] > s.p[owner].res[c.res];
    case "opponentHasLess":
      return s.p[opp].res[c.res] < s.p[owner].res[c.res];
    case "opponentHasAtLeast":
      return s.p[opp].res[c.res] >= c.n;
    case "lastRound":
      return s.round === ROUNDS;
    case "fieldCount":
      return s.p[owner].field.length >= c.n;
    case "fieldCardWithRoundsLeft":
      return s.p[owner].field.some((f) => f.roundsLeft === c.n);
    case "not":
      return !test(s, owner, c.cond);
  }
}

/** 効果を計算する（当てるのは applyReqs と、段の終わりの処理）。target は選んだ相手の場の札。 */
function evalOps(s: MatchState, owner: Side, src: Source, ops: Op[], target: number | null, out: StepEffects) {
  const opp = other(owner);
  const side = (w: "you" | "opponent"): Side => (w === "you" ? owner : opp);
  const attackMore = ruleOf(s, owner, "attack.more")?.n ?? 0;
  for (const o of ops) {
    switch (o.op) {
      case "get":
        out.reqs.push({ target: side(o.who), res: o.res, delta: amount(s, owner, o.n), src });
        break;
      case "lose": {
        const t = side(o.who);
        const n = amount(s, owner, o.n) + (t === opp ? attackMore : 0);
        const keys: Res[] =
          o.res === "smaller"
            ? s.p[t].res.A === s.p[t].res.B
              ? ["A", "B"]
              : [s.p[t].res.A < s.p[t].res.B ? "A" : "B"]
            : [o.res];
        for (const k of keys) out.reqs.push({ target: t, res: k, delta: -n, src });
        break;
      }
      case "take":
        out.reqs.push({ target: opp, res: o.res, delta: -(o.n + attackMore), src, takeBy: owner });
        break;
      case "protect":
        out.protect.push(owner);
        break;
      case "costUp":
        out.costUp.push({ on: opp, n: o.n });
        break;
      case "counter":
        out.counters.push({ on: opp, kind: o.kind });
        break;
      case "remove":
        if (target !== null) out.removes.push({ owner, target, onlyTimed: o.onlyTimed, src });
        break;
      case "suppress":
        if (target !== null) out.suppress.push({ owner, target, src });
        break;
      case "later":
        out.later.push({ owner, card: src.card, at: o.at, round: s.round, ops: o.ops });
        break;
      case "getBack":
        for (const k of RESOURCES) if (s.cur[owner].lost[k] > 0) out.reqs.push({ target: owner, res: k, delta: s.cur[owner].lost[k], src });
        break;
      case "scoreBonus":
        out.scoreBonus.push({ on: owner, n: o.n });
        break;
      case "if":
        evalOps(s, owner, src, test(s, owner, o.cond) ? o.then : (o.else ?? []), target, out);
        break;
      case "drainC": {
        const c = s.p[owner].res.C;
        if (c > 0) out.reqs.push({ target: owner, res: "C", delta: -c, src });
        out.reqs.push({ target: owner, res: "A", delta: Math.min(c, o.max) * o.perC + o.plus, src });
        break;
      }
    }
  }
}

// ---- 場 ----

function leaveField(s: MatchState, i: Side, id: number, eff: StepEffects, why: "expired" | "other" = "other") {
  const f = s.p[i].field;
  const k = f.findIndex((x) => x.id === id);
  if (k < 0) return;
  // 去る札自身の leave のルールも、去る前の場で引く（自分が去るときは「ほかの札」に当たらない）
  const another = ruleOf(s, i, "leave.another");
  const expired = ruleOf(s, i, "leave.expired");
  f.splice(k, 1);
  s.cur[i].leftField.push(id);
  if (another && another.id !== id) evalOps(s, i, { owner: i, card: another.id, fast: false, played: false }, another.ops, null, eff);
  if (expired && why === "expired") evalOps(s, i, { owner: i, card: expired.id, fast: false, played: false }, expired.ops, null, eff);
}

function enterField(s: MatchState, i: Side, c: RuleCard, eff: StepEffects) {
  const same = s.p[i].field.find((f) => (card(f.id) as RuleCard).bends === c.bends);
  if (same) leaveField(s, i, same.id, eff);
  else if (s.p[i].field.length >= FIELD_LIMIT) leaveField(s, i, s.p[i].field[0]!.id, eff);
  s.p[i].field.push({ id: c.id, roundsLeft: c.stay, entered: s.round, suppressedUntil: null });
}

/** 段の終わりの処理: 変化 → 場の札を外す・止める → 守り・費用・打ち消しの状態 → 後で起きる効果の登録。 */
function finishStep(s: MatchState, eff: StepEffects, enter: { owner: Side; card: RuleCard }[] = []) {
  applyReqs(s, eff.reqs);
  const after = emptyEffects();
  for (const r of eff.removes) {
    const holder = other(r.owner);
    const f = s.p[holder].field.find((x) => x.id === r.target);
    if (!f) continue;
    if (protectedAgainst(s, holder, r.src)) {
      if (!s.cur[holder].stopped.includes(r.src.card)) s.cur[holder].stopped.push(r.src.card);
      continue;
    }
    if (r.onlyTimed && f.roundsLeft === null) continue;
    leaveField(s, holder, r.target, after);
    s.cur[holder].changedByOpponent = true;
  }
  for (const r of eff.suppress) {
    const holder = other(r.owner);
    const f = s.p[holder].field.find((x) => x.id === r.target);
    if (!f) continue;
    if (protectedAgainst(s, holder, r.src)) {
      if (!s.cur[holder].stopped.includes(r.src.card)) s.cur[holder].stopped.push(r.src.card);
      continue;
    }
    f.suppressedUntil = s.round + 1;
    s.cur[holder].changedByOpponent = true;
  }
  for (const e of enter) enterField(s, e.owner, e.card, after);
  for (const i of eff.protect) s.cur[i].protectedByCard = true;
  for (const c of eff.costUp) s.cur[c.on].costUp += c.n;
  for (const c of eff.counters) s.cur[c.on].counters.push(c.kind);
  for (const b of eff.scoreBonus) s.p[b.on].scoreBonus += b.n;
  s.later.push(...eff.later);
  if (after.reqs.length > 0) applyReqs(s, after.reqs);
}

// ---- 費用 ----

/** 修正後の費用。修正はすべて足してから 0 の床をかける。 */
export function effectiveCost(s: MatchState, i: Side, c: Card): Record<Res, number> {
  const cost = { A: c.cost.A ?? 0, B: c.cost.B ?? 0, C: c.cost.C ?? 0 };
  let dC = 0;
  let dA = 0;
  const less = ruleOf(s, i, "cost.less");
  if (less && (less.atLeast === undefined || totalCost(c) >= less.atLeast)) dC -= less.n;
  const trade = ruleOf(s, i, "cost.trade");
  if (trade) {
    dC -= trade.lessC;
    dA += trade.moreA;
  }
  if (c.speed === "normal") dC += s.cur[i].costUp;
  return { A: Math.max(0, cost.A + dA), B: cost.B, C: Math.max(0, cost.C + dC) };
}

/** 払えるなら払う。払えなければ false。RC04 は C の不足だけを、C を全部払うことで許す。 */
function pay(s: MatchState, i: Side, c: Card): boolean {
  const cost = effectiveCost(s, i, c);
  const r = s.p[i].res;
  const short = RESOURCES.filter((k) => r[k] < cost[k]);
  if (short.length === 0) {
    for (const k of RESOURCES) r[k] -= cost[k];
    return true;
  }
  if (short.length === 1 && short[0] === "C" && hasRule(s, i, "cost.partialC")) {
    r.A -= cost.A;
    r.B -= cost.B;
    r.C = 0;
    return true;
  }
  return false;
}

// ---- ラウンド ----

function roundStart(s: MatchState) {
  const eff = emptyEffects();
  for (const i of [0, 1] as Side[]) {
    const src: Source = { owner: i, card: 0, fast: false, played: false };
    const more = ruleOf(s, i, "income.more");
    const instead = ruleOf(s, i, "income.instead");
    const perField = ruleOf(s, i, "income.perField");
    const share = ruleOf(s, i, "income.share");
    if (instead) {
      for (const k of RESOURCES) {
        const n = instead.get[k] ?? 0;
        if (n > 0) eff.reqs.push({ target: i, res: k, delta: n, src: { ...src, card: instead.id } });
      }
    } else if (perField) {
      eff.reqs.push({ target: i, res: "C", delta: s.p[i].field.length, src: { ...src, card: perField.id } });
    } else {
      eff.reqs.push({ target: i, res: "C", delta: INCOME_C + (more?.n ?? 0), src });
    }
    if (share) {
      eff.reqs.push({ target: i, res: "C", delta: share.you, src: { ...src, card: share.id } });
      eff.reqs.push({ target: other(i), res: "C", delta: share.opponent, src: { ...src, card: share.id } });
    }
  }
  applyReqs(s, eff.reqs);
  // 相手の収入を減らすルールは、収入が入った後に当てる（入る前の 0 で頭打ちにしないため）
  const less = emptyEffects();
  for (const i of [0, 1] as Side[]) {
    const r = ruleOf(s, i, "income.opponentLess");
    if (r) less.reqs.push({ target: other(i), res: "C", delta: -r.n, src: { owner: i, card: r.id, fast: false, played: false } });
  }
  applyReqs(s, less.reqs);
  const due = s.later.filter((l) => l.at === "nextRoundStart" && l.round === s.round - 1);
  s.later = s.later.filter((l) => !due.includes(l));
  const le = emptyEffects();
  for (const l of due) evalOps(s, l.owner, { owner: l.owner, card: l.card, fast: false, played: false }, l.ops, null, le);
  finishStep(s, le);
}

function passStep(s: MatchState) {
  const eff = emptyEffects();
  for (const i of [0, 1] as Side[]) {
    if (!s.cur[i].passed) continue;
    const src: Source = { owner: i, card: 0, fast: false, played: false };
    const get: Record<Res, number> = { A: PASS_GET.A, B: PASS_GET.B, C: 0 };
    const instead = ruleOf(s, i, "pass.instead");
    if (instead) {
      get.A = instead.get.A ?? 0;
      get.B = instead.get.B ?? 0;
    }
    if (ruleOf(s, i, "pass.aPerField")) get.A = s.p[i].field.length;
    const also = ruleOf(s, i, "pass.also");
    if (also) for (const k of RESOURCES) get[k] += also.get[k] ?? 0;
    const bonus = ruleOf(s, i, "pass.bonusIfOpponentPlays");
    if (bonus && s.cur[other(i)].played) {
      get.A += bonus.get.A ?? 0;
      get.B += bonus.get.B ?? 0;
    }
    for (const k of RESOURCES) if (get[k] > 0) eff.reqs.push({ target: i, res: k, delta: get[k], src });
    const drain = ruleOf(s, i, "pass.drainRich");
    if (drain && s.p[other(i)].res.C >= drain.atLeast) {
      eff.reqs.push({ target: other(i), res: "C", delta: -drain.n, src: { ...src, card: drain.id } });
    }
  }
  finishStep(s, eff);
}

/** 出した札の段（速い札・普通の札）。両者が先に払い、払った後の同じ状態から効果を計算する。 */
function cardStep(s: MatchState, speed: "fast" | "normal") {
  const playing: { i: Side; c: Card; target: number | null }[] = [];
  for (const i of [0, 1] as Side[]) {
    const pl = s.cur[i].played;
    if (!pl || s.cur[i].returned || s.cur[i].unpaid) continue;
    const c = card(pl.id);
    if (c.speed !== speed) continue;
    if (speed === "normal" && s.cur[i].counters.includes(c.kind)) {
      s.cur[i].returned = true;
      s.p[i].hand.push(c.id);
      continue;
    }
    playing.push({ i, c, target: pl.target });
  }
  const resolving: typeof playing = [];
  for (const x of playing) {
    if (pay(s, x.i, x.c)) resolving.push(x);
    else if (s.cur[x.i].costUp > 0) {
      s.cur[x.i].returned = true;
      s.p[x.i].hand.push(x.c.id);
    } else s.cur[x.i].unpaid = true;
  }
  const eff = emptyEffects();
  for (const x of resolving) {
    evalOps(s, x.i, { owner: x.i, card: x.c.id, fast: x.c.speed === "fast", played: true }, x.c.resolves, x.target, eff);
  }
  const enter = resolving.filter((x) => x.c.kind === "rule").map((x) => ({ owner: x.i, card: x.c as RuleCard }));
  finishStep(s, eff, enter);
}

function roundEnd(s: MatchState) {
  const eff = emptyEffects();
  for (const i of [0, 1] as Side[]) {
    const r = ruleOf(s, i, "roundEnd");
    if (r && test(s, i, r.cond)) evalOps(s, i, { owner: i, card: r.id, fast: false, played: false }, r.ops, null, eff);
  }
  finishStep(s, eff);
  const due = s.later.filter((l) => l.at === "endOfRound" && l.round === s.round);
  s.later = s.later.filter((l) => !due.includes(l));
  const le = emptyEffects();
  for (const l of due) evalOps(s, l.owner, { owner: l.owner, card: l.card, fast: false, played: false }, l.ops, null, le);
  finishStep(s, le);
  for (const i of [0, 1] as Side[]) if (s.cur[i].stopped.length > 0) s.p[i].stoppedRounds++;
  // 期限: 入ったラウンドの後、ラウンドの終わりごとに 1 減る。RL02 は持ち主のほかの札を 1 ラウンド延ばす
  const ex = emptyEffects();
  for (const i of [0, 1] as Side[]) {
    const extend = ruleOf(s, i, "leave.extend");
    const gone: number[] = [];
    for (const f of s.p[i].field) {
      if (f.roundsLeft === null || f.entered >= s.round) continue;
      f.roundsLeft--;
      const limit = extend && extend.id !== f.id ? -1 : 0;
      if (f.roundsLeft <= limit) gone.push(f.id);
    }
    for (const id of gone) leaveField(s, i, id, ex, "expired");
  }
  finishStep(s, ex);
}

// ---- 試合 ----

export function initMatch(decks: [number[], number[]]): MatchState {
  const player = (deck: number[]): PlayerState => ({
    res: { ...START },
    hand: [...deck],
    field: [],
    scoreBonus: 0,
    heavyPlayed: 0,
    stoppedRounds: 0,
  });
  const s: MatchState = { round: 1, over: false, p: [player(decks[0]), player(decks[1])], cur: [emptyRecord(), emptyRecord()], prev: null, later: [] };
  roundStart(s);
  return s;
}

/** 送ってよい手。構造の欄（chooses）だけで決まる。 */
export function legalMoves(s: MatchState, i: Side): MatchAction[] {
  if (s.over) return [];
  const out: MatchAction[] = [{ type: "pass" }];
  const targets = s.p[other(i)].field.map((f) => f.id);
  for (const id of s.p[i].hand) {
    const c = card(id);
    if (c.chooses === "card") for (const t of targets) out.push({ type: "play", card: id, target: t });
    else out.push({ type: "play", card: id });
  }
  return out;
}

export function playRound(s0: MatchState, acts: [MatchAction, MatchAction]): MatchState {
  if (s0.over) throw new Error("the match is over");
  const s = clone(s0);
  for (const i of [0, 1] as Side[]) {
    const a = acts[i];
    if (a.type === "pass") {
      s.cur[i].passed = true;
      continue;
    }
    const c = card(a.card);
    if (!s.p[i].hand.includes(a.card)) throw new Error(`card #${a.card} is not in hand`);
    s.p[i].hand = s.p[i].hand.filter((x) => x !== a.card);
    s.cur[i].played = { id: a.card, target: a.target ?? null };
    if (totalCost(c) >= 3) s.p[i].heavyPlayed++;
  }
  passStep(s);
  cardStep(s, "fast");
  cardStep(s, "normal");
  roundEnd(s);
  s.prev = s.cur;
  s.cur = [emptyRecord(), emptyRecord()];
  s.round++;
  if (s.round > ROUNDS) {
    s.over = true;
    endOfGame(s);
  } else roundStart(s);
  return s;
}

/** 試合の終わり: 手札のルールを読む。 */
function endOfGame(s: MatchState) {
  const eff = emptyEffects();
  for (const i of [0, 1] as Side[]) {
    const src: Source = { owner: i, card: 0, fast: false, played: false };
    const hand = s.p[i].hand.map(card);
    const highest = ruleOf(s, i, "hand.highestCostA");
    if (highest && hand.length > 0) eff.reqs.push({ target: i, res: "A", delta: Math.max(...hand.map(totalCost)), src: { ...src, card: highest.id } });
    const same = ruleOf(s, i, "hand.sameBends");
    if (same) {
      const fieldBends = new Set(s.p[i].field.map((f) => (card(f.id) as RuleCard).bends));
      if (hand.some((c) => c.kind === "rule" && fieldBends.has(c.bends))) {
        for (const k of ["A", "B"] as const) if (same.get[k]) eff.reqs.push({ target: i, res: k, delta: same.get[k], src: { ...src, card: same.id } });
      }
    }
    const free = ruleOf(s, i, "hand.freeCheapest");
    if (free) {
      const oneShots = hand.filter((c) => c.kind === "oneShot");
      if (oneShots.length > 0) {
        const low = Math.min(...oneShots.map(totalCost));
        const cheapest = oneShots.filter((c) => totalCost(c) === low);
        if (cheapest.length === 1) evalOps(s, i, { ...src, card: free.id }, contextFree(cheapest[0]!.resolves), null, eff);
      }
    }
  }
  applyReqs(s, eff.reqs);
}

/** RH04 で終了時に起きる文: ラウンド・試合・対象・出した札を読まない、決まった量の得る・失う・取るだけ。 */
function contextFree(ops: Op[]): Op[] {
  return ops.filter((o) => (o.op === "get" || o.op === "lose" || o.op === "take") && (o.op === "take" || typeof o.n === "number"));
}

export function score(s: MatchState, i: Side): number {
  const p = s.p[i];
  let base = Math.min(p.res.A, p.res.B);
  if (ruleOf(s, i, "score.aVsBPlusC")) base = Math.min(p.res.A, p.res.B + p.res.C);
  let n = base + p.scoreBonus;
  if (ruleOf(s, i, "score.perField")) n += p.field.length;
  if (ruleOf(s, i, "score.perHeavy")) n += p.heavyPlayed;
  const stopped = ruleOf(s, i, "score.perStoppedRound");
  if (stopped) n += Math.min(stopped.max, p.stoppedRounds);
  return n;
}

/** 勝った側（0 か 1）。引き分けは null。同点なら A + B で決める。 */
export function winner(s: MatchState): Side | null {
  const a = score(s, 0);
  const b = score(s, 1);
  if (a !== b) return a > b ? 0 : 1;
  const ta = s.p[0].res.A + s.p[0].res.B;
  const tb = s.p[1].res.A + s.p[1].res.B;
  if (ta !== tb) return ta > tb ? 0 : 1;
  return null;
}
