import { describe, expect, it } from "vitest";
import { CARDS } from "../../src/games/draftcards2/cards";
import { initMatch, type MatchAction, type MatchState, playRound, score } from "../../src/games/draftcards2/match";

const id = (code: string): number => {
  const c = CARDS.find((x) => x.code === code);
  if (!c) throw new Error(code);
  return c.id;
};
const P: MatchAction = { type: "pass" };
const play = (code: string, target?: string): MatchAction =>
  target === undefined ? { type: "play", card: id(code) } : { type: "play", card: id(code), target: id(target) };
/** 2 人のデッキ（足りない分は使わない札で埋める）。 */
function match(a: string[], b: string[]): MatchState {
  const pad = (xs: string[]) => [...xs.map(id), ...["FA01", "FB03", "FA06", "FB06", "FH02", "FK03", "FK04"].map(id).filter((x) => !xs.map(id).includes(x))].slice(0, 7);
  return initMatch([pad(a), pad(b)]);
}
const run = (s: MatchState, rounds: [MatchAction, MatchAction][]) => rounds.reduce((x, r) => playRound(x, r), s);

describe("draftcards2: 数字の基準", () => {
  it("全部パスすると A 6 / B 6 / C 7 で 6 点", () => {
    const s = run(match([], []), Array.from({ length: 5 }, () => [P, P] as [MatchAction, MatchAction]));
    expect(s.over).toBe(true);
    expect(s.p[0].res).toEqual({ A: 6, B: 6, C: 7 });
    expect(score(s, 0)).toBe(6);
  });

  it("札を出す筋は 10 点ほどになり、パスし続けるより強い", () => {
    const s = run(match(["FA01", "FB03", "FA06", "FB21"], []), [
      [play("FA01"), P],
      [play("FB03"), P],
      [P, P],
      [play("FA06"), P],
      [play("FB21"), P],
    ]);
    expect(s.p[0].res).toMatchObject({ A: 16, B: 10 });
    expect(score(s, 0)).toBe(10);
    expect(score(s, 1)).toBe(6);
  });
});

describe("draftcards2: 同時の解決と守り", () => {
  it("失う量は払った後の値で止まり、取る札は実際に失わせた分だけ得る", () => {
    // R1: 相手の B は 1。XT03 は 3 B を取ろうとするが 1 しか取れない
    const s = playRound(match(["XT03"], []), [play("XT03"), play("FA01")]);
    expect(s.p[1].res.B).toBe(0);
    expect(s.p[0].res.B).toBe(2);
  });

  it("速い守りは同じ段の速い札を止めず、普通の札は止める", () => {
    const a = playRound(match(["XP01"], ["XT04"]), [play("XP01"), play("XT04")]);
    expect(a.p[0].res.C).toBe(1); // 3 - 3 と、次のラウンドの収入 1
    const b = playRound(match(["XP01"], ["XT02"]), [play("XP01"), play("XT02")]);
    expect(b.p[0].res.A).toBe(3); // 取られず、XP01 の 2 A だけ増える
    expect(b.p[1].res.A).toBe(1);
    expect(b.prev![0].stopped).toEqual([id("XT02")]);
  });

  it("守りは、相手の札で得るものも止める", () => {
    // R1 に RG04 を置く（場に入るのは段の終わり）。R2 の初めに相手の RI06 の +1 C は届かない
    let s = playRound(match(["RG04"], ["RI06"]), [play("RG04"), play("RI06")]);
    const before = s.p[0].res.C;
    s = playRound(s, [P, P]);
    expect(s.p[0].res.C).toBe(before + 1); // 自分の収入 1 だけ
  });

  it("打ち消された札は費用を払わずに手札に戻る", () => {
    const s = playRound(match(["XP05"], ["FA01"]), [play("XP05"), play("FA01")]);
    expect(s.p[1].hand).toContain(id("FA01"));
    expect(s.p[1].res).toMatchObject({ A: 1, C: 4 }); // 払っていない 3 と、次のラウンドの収入 1
    expect(s.prev![1].returned).toBe(true);
  });

  it("費用を上げられて払えない札は、何もせず手札に戻る。払えれば上がった費用で解決する", () => {
    const a = playRound(match(["XP04"], ["FA06"]), [play("XP04"), play("FA06")]);
    expect(a.p[1].hand).toContain(id("FA06"));
    expect(a.p[1].res.A).toBe(1);
    const b = playRound(match(["XP04"], ["FA01"]), [play("XP04"), play("FA01")]);
    expect(b.p[1].res).toMatchObject({ A: 5, C: 1 }); // 3 - (1 + 2) と、次のラウンドの収入 1
  });

  it("相手の守りを無視する札は、守りを通す", () => {
    let s = playRound(match(["RG04"], ["RA03", "XT02"]), [play("RG04"), play("RA03")]);
    s = playRound(s, [P, play("XT02")]);
    expect(s.prev![0].stopped).toEqual([]);
  });
});

describe("draftcards2: 場と期限", () => {
  it("期限 2 の札は、入った次のラウンドから 2 ラウンドあって、その終わりに去る", () => {
    let s = playRound(match(["RG04"], []), [play("RG04"), P]);
    expect(s.p[0].field.map((f) => f.id)).toEqual([id("RG04")]);
    s = playRound(s, [P, P]);
    expect(s.p[0].field).toHaveLength(1);
    s = playRound(s, [P, P]);
    expect(s.p[0].field).toHaveLength(0);
    expect(s.prev![0].leftField).toEqual([id("RG04")]);
  });

  it("同じつまみの札が来たら古い方が去り、ほかの札が去ると RL01 が B を得る", () => {
    let s = playRound(match(["RL01", "RC01", "RC03"], []), [play("RL01"), P]);
    s = playRound(s, [play("RC01"), P]);
    const b = s.p[0].res.B;
    s = playRound(s, [play("RC03"), P]);
    expect(s.p[0].field.map((f) => f.id)).toEqual([id("RL01"), id("RC03")]);
    expect(s.p[0].res.B).toBe(b + 2 + 2); // 入ったときの 2 B と、RC01 が去った 2 B
  });

  it("ラウンドの終わりは RR → 後で起きる効果 → 期限の順で、期限の切れた札の RR もそのラウンドは読む", () => {
    // RR02 は期限なしなので、RL02 で延ばす対象ではない。ここでは RR が後で起きる効果より先に読まれることだけを見る
    let s = playRound(match(["RR02"], ["XP01"]), [play("RR02"), P]);
    const a = s.p[0].res.A;
    s = playRound(s, [P, play("XP01")]);
    expect(s.p[0].res.A).toBe(a + 1 + 3); // パスの 1 A と、相手が速い札を出した 3 A
  });
});
