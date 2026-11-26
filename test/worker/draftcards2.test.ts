import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { BASE, call } from "./helpers";

const GAME = "draftcards2";

/** view から送れる手を作る（このゲームは legal を送らない）。 */
function myAction(view: {
  phase: string;
  pack: number[];
  pool: number[];
  hand: { card: number }[];
}): unknown {
  if (view.phase === "draft") return { type: "pick", card: view.pack[0] };
  if (view.phase === "deck") return { type: "deck", cards: view.pool.slice(0, 7) };
  return { type: "pass" };
}

describe("draftcards2（部屋で通しで遊ぶ）", () => {
  it("練習相手 3 人と 4 人で、ドラフト・デッキ選び・2 卓の試合を最後まで進められ、ほかの人の札は見えない", async () => {
    const { json } = await call("POST", "/rooms", { body: { game: GAME, options: { practice: true, seats: 4 } } });
    const me = (await call("POST", `/rooms/${json.roomId}/join`)).json;
    expect((await call("POST", `/rooms/${json.roomId}/start`, { token: json.hostToken })).status).toBe(200);
    let acted = 0;
    for (let i = 0; i < 60; i++) {
      const s = (await call("GET", `/rooms/${json.roomId}/state`, { token: me.token })).json;
      expect(s.players).toHaveLength(4);
      expect(s).not.toHaveProperty("legal");
      const spectator = (await call("GET", `/rooms/${json.roomId}/state`)).json;
      for (const k of ["pack", "pool", "deck", "hand", "sent"]) expect(spectator.view).not.toHaveProperty(k);
      if (s.status === "finished") {
        expect(acted).toBe(12 + 3 + 15); // ピック 12 回、デッキ選び 3 回、試合 3 つ × 5 ラウンド
        expect(s.view.phase).toBe("over");
        expect(s.view.results).toHaveLength(6);
        expect(Object.keys(s.result.scores).sort()).toEqual(s.players.slice().sort());
        return;
      }
      // 練習相手は同時手番の始めに打つので、行動できるのは自分だけ（もう 1 つの卓も、自分の手を待っている）
      expect(s.currentPlayers).toEqual([me.playerId]);
      if (s.view.phase === "match") {
        const rounds = s.view.tables.map((t: { round: number }) => t.round);
        expect(new Set(rounds).size).toBe(1);
        for (const t of s.view.tables) {
          for (const p of t.players) if (p !== me.playerId) expect(t.ready[p]).toBe(true);
        }
      }
      const r = await call("POST", `/rooms/${json.roomId}/action`, { token: me.token, body: { turn: s.turn, action: myAction(s.view) } });
      expect(r.status).toBe(200);
      acted++;
    }
    throw new Error("did not finish");
  });

  it("rules に catalog（カードの読み方・schema・全カードの英文）が載り、Markdown にも出る", async () => {
    const r = (await call("GET", `/games/${GAME}/rules`)).json;
    expect(r.listsLegalActions).toBe(false);
    expect(r.catalog.items.length).toBeGreaterThanOrEqual(56);
    expect(r.catalog.schema).toHaveProperty("type", "object");
    expect(r.catalog.items[0].text.length).toBeGreaterThan(0);
    const md = await (await SELF.fetch(`${BASE}/games/${GAME}/rules.md`)).text();
    expect(md).toContain("## Catalog");
    expect(md).toContain("### Terms");
    expect(md).toContain(JSON.stringify(r.catalog.items[0]));
  });
});
