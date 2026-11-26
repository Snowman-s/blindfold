import type { Amount, Card, Cond, Op, Res, Rule } from "./model";

/**
 * IR から公開する英文を作る。英文と動作がずれないように、英文は手で書かずにここで生成する。
 * 文の形を変えたら、生成した全カードの英文のスナップショット（test/games/__snapshots__）の差分で確かめる。
 */

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const list = (xs: string[]): string => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const res = (n: number, r: Res): string => `${n} ${r}`;
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

function per(a: Exclude<Amount, number>): string {
  switch (a.per) {
    case "yourFieldCards":
      return "for each card in your field";
    case "opponentFieldCards":
      return "for each card in your opponent's field";
    case "cAfterPaying":
      return "for each C you have after paying";
    case "roundsLeftIncludingThis":
      return "for each round left in this match, including this one";
  }
}
/** 「N X」か「P X, and T more X for each ...」。max は数える値の上限。 */
function amountText(a: Amount, r: Res, more: boolean): string {
  if (typeof a === "number") return `${a} ${more ? "more " : ""}${r}`;
  const limit = a.max === undefined ? "" : a.times === 1 ? ` (at most ${a.max})` : ` (counting at most ${a.max})`;
  if (a.plus) return `${a.plus} ${more ? "more " : ""}${r}, and ${a.times} more ${r} ${per(a)}${limit}`;
  return `${a.times} ${more ? "more " : ""}${r} ${per(a)}${limit}`;
}

export function condText(c: Cond): string {
  switch (c.c) {
    case "opponentPassed":
      return "your opponent passed this round";
    case "bothPassed":
      return "you and your opponent both passed this round";
    case "youPassedPrev":
      return "you passed in the previous round";
    case "youPlayedCostAtLeastPrev":
      return `you played a card that costs ${c.n} or more in the previous round`;
    case "youPlayedRulePrev":
      return "you played a rule card in the previous round";
    case "opponentPlayedCostAtLeast":
      return `your opponent played a card that costs ${c.n} or more this round`;
    case "opponentPlayedFast":
      return "your opponent played a fast card this round";
    case "opponentPlayedRule":
      return "your opponent played a rule card this round";
    case "opponentPlayedCard":
      return "your opponent played a card this round";
    case "opponentPlayedCostlier":
      return "your opponent played a card that costs more than the card you played this round";
    case "youAreProtected":
      return "you are protected this round";
    case "protectionStopped":
      return "your protection stopped a card of your opponent's this round";
    case "playedByOpponentMadeYouLose":
      return "a card your opponent played this round made you lose any resource";
    case "opponentChangedYou":
      return "a card of your opponent changed you this round";
    case "lostToOpponentPrev":
      return "your opponent's cards made you lose any resource in the previous round";
    case "cardLeftYourFieldPrev":
      return "a card left your field in the previous round";
    case "opponentHasMore":
      return `your opponent has more ${c.res} than you`;
    case "opponentHasLess":
      return `your opponent has less ${c.res} than you`;
    case "opponentHasAtLeast":
      return `your opponent has ${c.n} ${c.res} or more`;
    case "lastRound":
      return "this is the last round";
    case "fieldCount":
      return `you have ${c.n} or more cards in your field`;
    case "fieldCardWithRoundsLeft":
      return `a card in your field has ${plural(c.n, "round")} left`;
    case "not":
      if (c.cond.c === "opponentChangedYou") return "no card of your opponent changed you this round";
      throw new Error(`no text for not(${c.cond.c})`);
  }
}

/**
 * 効果の列を文にする。続く単純な効果は 1 文にまとめ、条件・後で起きる効果・費用を上げる効果は文を分ける。
 * gained は、同じ札でもう得たリソース（「N more X」と書くため）。
 */
function opsText(ops: Op[], gained: Set<Res> = new Set()): string[] {
  const sentences: string[] = [];
  let clauses: string[] = [];
  const flush = () => {
    if (clauses.length > 0) sentences.push(cap(clauses.join(", and ")) + ".");
    clauses = [];
  };
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i]!;
    switch (o.op) {
      case "get": {
        if (o.who === "opponent") {
          // 続く決まった量の「相手が得る」をまとめる（your opponent gets 1 A and 1 B）
          let j = i;
          while (j < ops.length && ops[j]!.op === "get" && (ops[j] as Extract<Op, { op: "get" }>).who === "opponent" && typeof (ops[j] as Extract<Op, { op: "get" }>).n === "number" && typeof o.n === "number") j++;
          if (j === i) j = i + 1;
          const parts = (ops.slice(i, j) as Extract<Op, { op: "get" }>[]).map((x) => amountText(x.n, x.res, false));
          clauses.push(`your opponent gets ${list(parts)}`);
          i = j - 1;
          break;
        }
        // 続く「you get」をまとめる。決まった量どうし（you get 4 A and 4 B）と、同じ数え方どうし
        // （1 more A and 1 B for each C you have after paying）を 1 つにし、前の句も「you get」なら繰り返さない
        const same = (x: Op): x is Extract<Op, { op: "get" }> =>
          x.op === "get" && x.who === "you" && (typeof o.n === "number" ? typeof x.n === "number" : JSON.stringify(x.n) === JSON.stringify(o.n));
        let j = i;
        while (j < ops.length && same(ops[j]!)) j++;
        const group = ops.slice(i, j) as Extract<Op, { op: "get" }>[];
        let text: string;
        if (typeof o.n === "number") text = list(group.map((x) => amountText(x.n, x.res, gained.has(x.res))));
        else {
          const heads = group.map((x) => amountText(x.n, x.res, gained.has(x.res)));
          // 数え方の部分（for each ...）は最後の 1 つにだけ書く
          const tail = heads[0]!.slice(heads[0]!.indexOf(" for each"));
          text = list(heads.map((h) => h.slice(0, h.indexOf(" for each")))) + tail;
        }
        for (const x of group) gained.add(x.res);
        const prevIsGet = clauses.length > 0 && clauses[clauses.length - 1]!.startsWith("you get");
        clauses.push(prevIsGet && typeof o.n !== "number" ? text : `you get ${text}`);
        i = j - 1;
        break;
      }
      case "lose": {
        const who = o.who === "you" ? "you lose" : "your opponent loses";
        if (o.res === "smaller") {
          const n = typeof o.n === "number" ? o.n : 0;
          clauses.push(`${who} ${n} of whichever of A and B they have less of (${n} of each, if they are equal)`);
        } else clauses.push(`${who} ${amountText(o.n, o.res, false)}`);
        break;
      }
      case "take": {
        // 続く「取る」をまとめる（you take 1 A and 1 B from your opponent）
        let j = i;
        while (j < ops.length && ops[j]!.op === "take") j++;
        const parts = (ops.slice(i, j) as Extract<Op, { op: "take" }>[]).map((x) => res(x.n, x.res));
        clauses.push(`you take ${list(parts)} from your opponent`);
        i = j - 1;
        break;
      }
      case "protect":
        clauses.push("you are protected this round");
        break;
      case "scoreBonus":
        clauses.push(`your score at the end of this match is ${o.n} higher`);
        break;
      case "drainC":
        clauses.push(`you lose all your C, and you get ${o.perC} A for each C you lost (counting at most ${o.max}), plus ${o.plus} A`);
        gained.add("A");
        break;
      case "remove":
        // 期限のある札だけを外し、続けて止める札は「なければ止まる」と 1 文で書く（XR02）
        if (o.onlyTimed && ops[i + 1]?.op === "suppress") {
          clauses.push(
            "if the target card has a time limit, it leaves its field; otherwise, it does nothing until the end of the next round (if this is the last round, until the end of the game)",
          );
          i++;
        } else clauses.push(o.onlyTimed ? "if the target card has a time limit, it leaves its field" : "the target card leaves its field");
        break;
      case "suppress":
        clauses.push("the target card does nothing until the end of the next round (if this is the last round, until the end of the game)");
        break;
      case "getBack":
        clauses.push("you get back every resource that your opponent's cards made you lose this round");
        break;
      case "costUp":
        flush();
        sentences.push(`Your opponent's normal card this round costs ${o.n} C more.`, "If they cannot pay, it does nothing and goes back to their hand.");
        break;
      case "counter":
        flush();
        sentences.push(
          `If your opponent played ${o.kind === "oneShot" ? "a normal one-shot card" : "a rule card"} this round, it does nothing and goes back to their hand.`,
        );
        break;
      case "if": {
        flush();
        const then = opsText(o.then, new Set(gained)).map((x, k) => (k === 0 ? x.charAt(0).toLowerCase() + x.slice(1) : x));
        sentences.push(`If ${condText(o.cond)}, ${then.join(" ")}`);
        if (o.else) sentences.push(...opsText(o.else, new Set(gained)).map((x, k) => (k === 0 ? `Otherwise, ${x.charAt(0).toLowerCase()}${x.slice(1)}` : x)));
        break;
      }
      case "later": {
        flush();
        const when = o.at === "endOfRound" ? "At the end of this round" : "At the start of the next round";
        const body = opsText(o.ops, gained).map((x, k) => (k === 0 ? x.charAt(0).toLowerCase() + x.slice(1) : x));
        sentences.push(`${when}, ${body.join(" ")}`);
        break;
      }
    }
  }
  flush();
  return sentences;
}

const getText = (g: Partial<Record<Res, number>>): string =>
  list((["A", "B", "C"] as const).filter((k) => (g[k] ?? 0) > 0).map((k) => res(g[k]!, k)));
const lower = (xs: string[]): string => xs.map((x, k) => (k === 0 ? x.charAt(0).toLowerCase() + x.slice(1) : x)).join(" ");

function ruleText(r: Rule): string {
  switch (r.k) {
    case "income.more":
      return `at the start of each round you get ${r.n} more C`;
    case "income.instead":
      return `at the start of each round you get ${getText(r.get)} instead of 1 C`;
    case "income.perField":
      return "at the start of each round you get 1 C for each card in your field instead of 1 C";
    case "income.share":
      return `at the start of each round you get ${r.you} more C, and your opponent gets ${r.opponent} more C`;
    case "income.opponentLess":
      return `at the start of each round, after income, your opponent loses ${r.n} C`;
    case "pass.also":
      return `when you pass, you also get ${getText(r.get)}`;
    case "pass.instead":
      return `when you pass, you get ${getText(r.get)} instead of 1 A and 1 B`;
    case "pass.aPerField":
      return "when you pass, you get 1 A for each card in your field instead of 1 A";
    case "pass.drainRich":
      return `when you pass, if your opponent has ${r.atLeast} C or more, they lose ${r.n} C`;
    case "pass.bonusIfOpponentPlays":
      return `when you pass in a round when your opponent plays a card, you get ${list((["A", "B"] as const).filter((k) => r.get[k]).map((k) => `${r.get[k]} more ${k}`))}`;
    case "cost.less":
      return r.atLeast === undefined ? `your cards cost ${r.n} C less` : `your cards that cost ${r.atLeast} or more cost ${r.n} C less`;
    case "cost.partialC":
      return "if you cannot pay all of the C in a card's cost, you pay all your C and it still resolves";
    case "cost.trade":
      return `your cards cost ${r.lessC} C less and ${r.moreA} A more`;
    case "score.perField":
      return "your score is 1 higher for each card in your field";
    case "score.aVsBPlusC":
      return "your score is the smaller of two numbers: A, and B plus C";
    case "score.perHeavy":
      return `your score is 1 higher for each card that costs ${r.atLeast} or more that you played in this match`;
    case "score.perStoppedRound":
      return `your score is 1 higher for each round of this match in which your protection stopped a card of your opponent's (at most ${r.max})`;
    case "hand.highestCostA":
      return "at the end of the game, you get A equal to the highest total cost among the cards in your hand";
    case "hand.freeCheapest":
      return 'at the end of the game, the "When this resolves" sentences of the one-shot card in your hand with the lowest total cost happen, without paying its cost. If several cards are tied, nothing happens. Sentences that refer to a round, the match, a target or a played card do nothing';
    case "hand.sameBends":
      return `at the end of the game, if a card in your hand bends the same rule as a card in your field, you get ${getText(r.get)}`;
    case "protect.whenPass":
      return "you are protected in rounds when you pass";
    case "protect.cap":
      return `your opponent's cards make you lose at most ${r.n} of each resource in a round`;
    case "protect.always":
      return "you are protected";
    case "protect.fromFast":
      return "you are protected from your opponent's fast cards";
    case "protect.fromCheap":
      return `you are protected from your opponent's cards that cost ${r.atMost} or less`;
    case "protect.hidePass":
      return "your opponent's cards treat you as not having passed";
    case "roundEnd":
      return `at the end of each round, if ${condText(r.cond)}, ${lower(opsText(r.ops))}`.replace(/\.$/, "");
    case "leave.another":
      return `when another card leaves your field, ${lower(opsText(r.ops))}`.replace(/\.$/, "");
    case "leave.extend":
      return "your other field cards with a time limit stay 1 round longer";
    case "leave.expired":
      return `when a card leaves your field because its time limit ran out, ${lower(opsText(r.ops))}`.replace(/\.$/, "");
    case "attack.more":
      return `when your card makes your opponent lose a resource, they lose ${r.n} more of it`;
    case "attack.getC":
      return `when your card makes your opponent lose any resource, you get ${r.n} C`;
    case "attack.ignoreProtect":
      return "your cards ignore your opponent's protection";
  }
}

/** 公開する英文（1 要素が 1 文）。 */
export function cardText(c: Card): string[] {
  const out: string[] = [];
  const resolves = opsText(c.resolves);
  if (resolves.length > 0) out.push(`When this resolves, ${lower(resolves)}`);
  if (c.kind === "rule") out.push(`While this is in your field, ${ruleText(c.rule)}.`);
  return out;
}
