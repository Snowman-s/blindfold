import { describe, expect, it } from "vitest";
import { CARDS } from "../../src/games/draftcards2/cards";
import { bendsOf } from "../../src/games/draftcards2/model";
import { cardText } from "../../src/games/draftcards2/text";

describe("draftcards2 catalog", () => {
  it("id とコードは重ならず、id は v1 の 1〜60 を使わない", () => {
    expect(new Set(CARDS.map((c) => c.id)).size).toBe(CARDS.length);
    expect(new Set(CARDS.map((c) => c.code)).size).toBe(CARDS.length);
    expect(CARDS.every((c) => c.id > 100)).toBe(true);
  });

  it("ルールの札は bends と、ルールの種類のつまみが一致し、すべて普通の速さ", () => {
    for (const c of CARDS) {
      if (c.kind !== "rule") continue;
      expect(bendsOf(c.rule), c.code).toBe(c.bends);
      expect(c.speed, c.code).toBe("normal");
    }
  });

  it("対象を選ぶ札だけが、対象を読む効果を持つ", () => {
    for (const c of CARDS) {
      const usesTarget = c.resolves.some((o) => o.op === "remove" || o.op === "suppress");
      expect(usesTarget, c.code).toBe(c.chooses === "card");
    }
  });

  it("英文に日本語が入らない", () => {
    for (const c of CARDS) for (const t of cardText(c)) expect(t, c.code).not.toMatch(/[぀-ヿ一-鿿]/);
  });

  it("生成した英文（変えたら差分を読んで確かめる）", async () => {
    const lines = CARDS.map((c) => `- #${c.id} ${c.code}: ${cardText(c).join(" / ")}`);
    await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot("./__snapshots__/draftcards2-texts.md");
  });
});
