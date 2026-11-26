import { describe, expect, it } from "vitest";
import { draftcards2 } from "../../src/games/draftcards2";
import { CARDS } from "../../src/games/draftcards2/cards";
import { DECK_SIZE, type LeagueState, PACK_SIZE, PACKS, standings } from "../../src/games/draftcards2/league";
import { cardSchema } from "../../src/games/draftcards2/schemas";
import { GameError } from "../../src/games/types";
import { createRng, rngForTurn } from "../../src/lib/rng";

// リーグ（ドラフト・デッキ選び・回戦・抜けたとき）の規則。1 試合の規則は draftcards2-match.test.ts、共通の検査は all-games.test.ts。

const g = draftcards2;
const P2 = ["p1", "p2"];
const P3 = ["p1", "p2", "p3"];
const P4 = ["p1", "p2", "p3", "p4"];

type Event = { at: number; pids: string[]; why: "timeout" | "resign" };

/** 練習相手どうしで進める。until が true を返したらそこで止める。events の turn で抜けさせる。 */
function run(players: string[], seed: string, opts: { until?: (s: LeagueState) => boolean; events?: Event[]; check?: (s: LeagueState) => void } = {}) {
  const r = createRng(`bot:${seed}`);
  let s = g.init(players, seed, null);
  let turn = 0;
  while (g.result(s) === null && !opts.until?.(s)) {
    for (const e of opts.events ?? []) {
      if (e.at !== turn) continue;
      s = e.why === "timeout" ? g.onTimeout!(s, e.pids, rngForTurn(seed, turn)) : g.onResign!(s, e.pids[0]!, rngForTurn(seed, turn));
      turn++;
    }
    if (g.result(s) !== null) break;
    const cur = g.currentPlayers(s);
    expect(cur.length, `turn ${turn}`).toBeGreaterThan(0);
    const pid = cur[r.int(cur.length)]!;
    s = g.apply(s, pid, g.practiceAction!(s, pid, r), rngForTurn(seed, turn));
    turn++;
    opts.check?.(s);
    expect(turn).toBeLessThan(2000);
  }
  return s;
}

function checkViews(s: LeagueState) {
  for (const pid of [...s.players, null]) {
    const v = g.view(s, pid);
    const parsed = g.viewSchema.safeParse(v);
    if (!parsed.success) throw new Error(`viewer ${pid}: ${parsed.error.message}`);
  }
}

describe("draftcards2 catalog (public shape)", () => {
  it("every card satisfies the public card schema", () => {
    for (const c of g.catalog!.items) expect(cardSchema.safeParse(c).error?.issues).toBeUndefined();
    expect(g.catalog!.items).toHaveLength(CARDS.length);
  });

  it("a 4-player game deals at most the whole catalog", () => {
    expect(4 * PACKS * PACK_SIZE).toBeLessThanOrEqual(CARDS.length);
  });
});

describe("draftcards2 league", () => {
  it.each([
    [2, P2],
    [3, P3],
    [4, P4],
  ])("%i players: practice games finish, with valid views in every position", (_, players) => {
    for (let seed = 0; seed < 30; seed++) {
      const s = run(players, `n${players.length}:${seed}`, { check: checkViews });
      const res = g.result(s)!;
      expect(res.winners.length).toBeGreaterThan(0);
      expect(g.currentPlayers(s)).toEqual([]);
      for (const p of players) expect(s.pools[p]).toHaveLength(PACKS * PACK_SIZE);
    }
  });

  it("4 players: everyone plays everyone once, two tables per league round", () => {
    const s = run(P4, "rr");
    expect(s.results).toHaveLength(6);
    const pairs = s.results.map((r) => [...r.players].sort().join("-")).sort();
    expect(new Set(pairs).size).toBe(6);
    for (const p of P4) expect(standings(s)[p]!.matches).toBe(3);
  });

  it("4 players: both tables wait for each other (one turn for the four players)", () => {
    const s = run(P4, "lock", { until: (x) => x.phase === "match" });
    expect([...g.currentPlayers(s)].sort()).toEqual(P4);
    // 1 卓の 2 人が出しても、その卓は進まない
    const r = createRng("x");
    let t = s;
    for (const p of s.tables[0]!.players) t = g.apply(t, p, g.practiceAction!(t, p, r), r);
    expect(t.tables[0]!.match!.round).toBe(1);
    expect([...g.currentPlayers(t)].sort()).toEqual([...s.tables[1]!.players].sort());
    for (const p of s.tables[1]!.players) t = g.apply(t, p, g.practiceAction!(t, p, r), r);
    expect(t.tables.map((x) => x.match!.round)).toEqual([2, 2]);
  });

  it("3 players: one player sits out each league round and is not asked to act", () => {
    const s = run(P3, "rest", { until: (x) => x.phase === "deck" });
    expect(s.tables).toHaveLength(1);
    const resting = P3.find((p) => !s.tables[0]!.players.includes(p))!;
    expect(g.currentPlayers(s)).not.toContain(resting);
    expect(() => g.apply(s, resting, { type: "pass" }, createRng("1"))).toThrow(/sit out/);
    const end = run(P3, "rest");
    expect(end.results).toHaveLength(3);
  });

  it("2 players: the draft has two empty seats, so a returning pack has lost more than the opponent's pick", () => {
    const s = g.init(P2, "two", null);
    expect(s.seats).toEqual(["p1", null, "p2", null]);
    expect(s.packs).toHaveLength(4);
    const r = createRng("x");
    let t = s;
    for (const p of P2) t = g.apply(t, p, g.practiceAction!(t, p, r), rngForTurn("two", 0));
    // 各席のパックは 1 枚ずつ減り、p1 には空いた席（3）のパックが来る
    expect(t.packs.map((x) => x.length)).toEqual([6, 6, 6, 6]);
    for (const id of t.packs[0]!) expect(s.packs[3]).toContain(id);
  });

  it("2 players: the series stops once a player is ahead by more wins than matches left", () => {
    let stopped = 0;
    for (let seed = 0; seed < 40; seed++) {
      const s = run(P2, `bo3:${seed}`);
      const st = standings(s);
      const [a, b] = P2.map((p) => st[p]!.wins);
      if (s.results.length === 2) {
        stopped++;
        expect(Math.abs(a! - b!)).toBe(2);
      } else expect(s.results).toHaveLength(3);
    }
    expect(stopped).toBeGreaterThan(0);
  });

  it("rejects bad decks", () => {
    const s = run(P2, "deck", { until: (x) => x.phase === "deck" });
    const pool = s.pools["p1"]!;
    const other = CARDS.map((c) => c.id).find((id) => !pool.includes(id))!;
    const bad = [pool.slice(0, DECK_SIZE - 1), [...pool.slice(0, DECK_SIZE - 1), pool[0]!], [...pool.slice(0, DECK_SIZE - 1), other]];
    for (const cards of bad) expect(() => g.apply(s, "p1", { type: "deck", cards }, createRng("1"))).toThrow(GameError);
    expect(() => g.apply(s, "p1", { type: "pass" }, createRng("1"))).toThrow(GameError);
    const ok = g.apply(s, "p1", { type: "deck", cards: pool.slice(0, DECK_SIZE) }, createRng("1"));
    expect(g.currentPlayers(ok)).toEqual(["p2"]);
  });

  it("rejects plays that are not allowed", () => {
    const s = run(P2, "play", { until: (x) => x.phase === "match" });
    const m = s.tables[0]!.match!;
    const notMine = s.pools["p1"]!.find((id) => !m.p[0].hand.includes(id))!;
    expect(() => g.apply(s, "p1", { type: "play", card: notMine }, createRng("1"))).toThrow(GameError);
    const targetless = m.p[0].hand.find((id) => CARDS.find((c) => c.id === id)!.chooses === "none");
    if (targetless) expect(() => g.apply(s, "p1", { type: "play", card: targetless, target: 101 }, createRng("1"))).toThrow(/does not target/);
    const once = g.apply(s, "p1", { type: "pass" }, createRng("1"));
    expect(() => g.apply(once, "p1", { type: "pass" }, createRng("1"))).toThrow(/already acted/);
  });
});

describe("draftcards2 hidden information", () => {
  it("nobody else sees your pack, pool, deck, hand or unrevealed move", () => {
    const s0 = run(P2, "hide", { until: (x) => x.phase === "match" && x.tables[0]!.match!.round === 2 });
    const s = g.apply(s0, "p1", g.practiceAction!(s0, "p1", createRng("1")), createRng("1"));
    for (const viewer of ["p2", null]) {
      const v = g.view(s, viewer) as Record<string, unknown>;
      const text = JSON.stringify({ ...v, pool: undefined, deck: undefined, hand: undefined, sent: undefined, pack: undefined });
      expect(text).not.toContain(JSON.stringify(s.acts["p1"]));
      if (viewer === null) for (const k of ["pack", "pool", "deck", "hand", "sent"]) expect(v).not.toHaveProperty(k);
    }
    const mine = g.view(s, "p1") as { sent: unknown; deck: number[]; hand: { card: number }[] };
    expect(mine.sent).toEqual(s.acts["p1"]);
    expect(mine.hand.map((h) => h.card)).toEqual([...s.tables[0]!.match!.p[0].hand].sort((a, b) => a - b));
    // 相手から見えるのは、出したかどうかだけ
    const theirs = g.view(s, "p2") as { tables: { ready: Record<string, boolean> }[]; sent: unknown };
    expect(theirs.tables[0]!.ready).toEqual({ p1: true, p2: false });
    expect(theirs.sent).toBeNull();
  });

  it("the next pack stays hidden during the first pack", () => {
    const s = g.init(P4, "packs", null);
    const v = JSON.stringify(g.view(s, null));
    for (const pack of s.nextPacks) expect(v).not.toContain(JSON.stringify([...pack].sort((a, b) => a - b)));
  });

  it("the last round of a match can be read from previousTables after the next league round starts", () => {
    const s = run(P4, "prev", { until: (x) => x.leagueRound === 2 });
    const v = g.view(s, null) as { previousTables: { done: boolean; lastRound: { round: number } | null }[] };
    expect(v.previousTables).toHaveLength(2);
    for (const t of v.previousTables) {
      expect(t.done).toBe(true);
      expect(t.lastRound?.round).toBe(5);
    }
  });
});

describe("draftcards2 leaving", () => {
  it("2 players: the other player wins at once", () => {
    for (const phase of ["draft", "deck", "match"] as const) {
      const s = run(P2, `l2:${phase}`, { until: (x) => x.phase === phase });
      const out = g.onResign!(s, "p1", createRng("1"));
      expect(g.result(out)).toMatchObject({ winners: ["p2"] });
      expect(() => g.onResign!(out, "p2", createRng("1"))).toThrow(GameError);
    }
  });

  it("4 players: the current and later matches become walkovers, and the leaver ranks last", () => {
    const s = run(P4, "l4", { until: (x) => x.phase === "match" && x.leagueRound === 1 });
    const leaver = s.tables[0]!.players[0];
    const opp = s.tables[0]!.players[1];
    const out = g.onTimeout!(s, [leaver], createRng("1"));
    expect(out.results.at(-1)).toMatchObject({ players: [leaver, opp], winner: opp, walkover: true, scores: null });
    expect(g.currentPlayers(out)).not.toContain(leaver);
    expect(g.currentPlayers(out)).not.toContain(opp);
    const finished = (() => {
      const r = createRng("rest");
      let t = out;
      let turn = 0;
      while (g.result(t) === null) {
        const pid = g.currentPlayers(t)[0]!;
        t = g.apply(t, pid, g.practiceAction!(t, pid, r), rngForTurn("l4", turn++));
      }
      return t;
    })();
    const walkovers = finished.results.filter((r) => r.players.includes(leaver));
    expect(walkovers).toHaveLength(3);
    for (const w of walkovers) expect(w).toMatchObject({ walkover: true, scores: null });
    expect(g.result(finished)!.winners).not.toContain(leaver);
  });

  it("never leaves currentPlayers empty while the game goes on, whoever leaves when", () => {
    for (let seed = 0; seed < 60; seed++) {
      const r = createRng(`drops:${seed}`);
      const events: Event[] = [];
      for (let k = 0; k < 2; k++) events.push({ at: r.int(60), pids: [P4[r.int(4)]!], why: r.next() < 0.5 ? "timeout" : "resign" });
      // 同じ人が二度投了しないように、2 人目は別の人にする
      if (events[1]!.pids[0] === events[0]!.pids[0]) events[1]!.pids = [P4[(P4.indexOf(events[0]!.pids[0]!) + 1) % 4]!];
      if (events[1]!.at === events[0]!.at) events[1]!.at++;
      const s = run(P4, `drops:${seed}`, { events, check: checkViews });
      const res = g.result(s)!;
      for (const e of events) expect(res.winners).not.toContain(e.pids[0]);
    }
  });

  it("when everyone left at the same moment, nobody wins", () => {
    const s = run(P3, "all", { until: (x) => x.phase === "deck" });
    expect(g.result(g.onTimeout!(s, P3, createRng("1")))).toMatchObject({ winners: [] });
  });
});

describe("draftcards2 practice opponent", () => {
  it("decides fast enough for the free plan (both tables resolving and three bots choosing)", () => {
    // 1 回の呼び出しで 10 ms を全員で分ける。最後の 1 人の手（両卓の解決）と、続く 3 人の練習相手の選択をまとめて測る。
    // 最大値は GC で揺れるので、上位 1% の値で見る
    const heavy: number[] = [];
    for (let seed = 0; seed < 30; seed++) {
      const r = createRng(`cpu:${seed}`);
      let s = g.init(P4, `cpu:${seed}`, null);
      let turn = 0;
      while (g.result(s) === null) {
        const cur = g.currentPlayers(s);
        const pid = cur[0]!;
        const t0 = performance.now();
        s = g.apply(s, pid, g.practiceAction!(s, pid, r), rngForTurn(`cpu:${seed}`, turn++));
        if (cur.length > 1 || s.phase !== "match") continue;
        for (const q of g.currentPlayers(s).slice(0, 3)) g.practiceAction!(s, q, r);
        if (seed >= 5) heavy.push(performance.now() - t0);
      }
    }
    heavy.sort((a, b) => a - b);
    expect(heavy[Math.floor(0.99 * (heavy.length - 1))]).toBeLessThan(5);
  });
});
