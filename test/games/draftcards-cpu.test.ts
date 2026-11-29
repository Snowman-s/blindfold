import { describe, expect, it, vi } from "vitest";
import { draftcards } from "../../src/games/draftcards";
import { createRng, rngForTurn } from "../../src/lib/rng";

// 練習相手の重さは、1 回の呼び出しで流すラウンドの数（playRound の回数）で測る。
// 時間で測ると、CI では並んで走るほかのテストに CPU を取られて、手元の 3〜4 倍の値になり落ちる。
// vi.mock は import より前に巻き上げられるので、エンジンの中の playRound も数えられる。
const counter = vi.hoisted(() => ({ rounds: 0 }));
vi.mock("../../src/games/draftcards/match", async (importOriginal) => {
  const m = await importOriginal<typeof import("../../src/games/draftcards/match")>();
  return {
    ...m,
    playRound: (...args: Parameters<typeof m.playRound>) => {
      counter.rounds++;
      return m.playRound(...args);
    },
  };
});

const g = draftcards;
const P4 = ["p1", "p2", "p3", "p4"];

describe("draftcards practice opponent", () => {
  it("decides fast enough for the free plan (both tables resolving and three bots choosing)", () => {
    // 1 回の呼び出しで 10 ms を全員で分ける。最後の 1 人の手（両卓の解決）と、続く 3 人の練習相手の選択をまとめて数える。
    // 手元では 1 ラウンド 15 µs ほどで、いちばん重い局面は 130 ラウンド（2 ms ほど）。
    // 200 ラウンド（3 ms ほど）を上限にし、遅い機械と、ほかの処理（apply・view・送信）の分を残す。
    let max = 0;
    for (let seed = 0; seed < 30; seed++) {
      const r = createRng(`cpu:${seed}`);
      let s = g.init(P4, `cpu:${seed}`, null);
      let turn = 0;
      while (g.result(s) === null) {
        const cur = g.currentPlayers(s);
        const pid = cur[0]!;
        counter.rounds = 0;
        s = g.apply(s, pid, g.practiceAction!(s, pid, r), rngForTurn(`cpu:${seed}`, turn++));
        if (cur.length > 1 || s.phase !== "match") continue;
        for (const q of g.currentPlayers(s).slice(0, 3)) g.practiceAction!(s, q, r);
        max = Math.max(max, counter.rounds);
      }
    }
    expect(max).toBeGreaterThan(0);
    expect(max).toBeLessThanOrEqual(200);
  });
});
