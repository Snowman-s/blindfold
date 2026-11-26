/**
 * draftcards v2 の catalog を Markdown の表にする（配らない。設計資料用）。
 * 手で書いた一覧はコードとずれるので、資料の一覧はいつもこれで作り直す。
 *
 *   pnpm tsx scripts/draftcards2-cardlist.ts > <出力先>.md
 */
import { CARDS } from "../src/games/draftcards2/cards";
import { RESOURCES } from "../src/games/draftcards2/model";
import { cardText } from "../src/games/draftcards2/text";
import { DIRECTION_LABEL, directionOf } from "./draftcards2-directions";

const cost = (c: (typeof CARDS)[number]) =>
  RESOURCES.filter((k) => c.cost[k]).map((k) => `${c.cost[k]} ${k}`).join(", ") || "0";
const esc = (s: string) => s.replace(/\|/g, "\\|");

console.log("| id | コード | 種類 | 費用 | 速さ | bends | 期限 | 選ぶ | 方向 | text |");
console.log("|---|---|---|---|---|---|---|---|---|---|");
for (const c of CARDS) {
  const d = directionOf(c.code);
  const row = [
    String(c.id),
    c.code,
    c.kind === "rule" ? "ルール" : "一度きり",
    cost(c),
    c.speed === "fast" ? "速い" : "普通",
    c.kind === "rule" ? c.bends : "",
    c.kind === "rule" ? (c.stay === null ? "なし" : String(c.stay)) : "",
    c.chooses === "card" ? "相手の場の札" : "",
    d ? DIRECTION_LABEL[d] : "",
    esc(cardText(c).join(" / ")),
  ];
  console.log(`| ${row.join(" | ")} |`);
}
console.log(`\n計 ${CARDS.length} 枚（ルール ${CARDS.filter((c) => c.kind === "rule").length}、一度きり ${CARDS.filter((c) => c.kind === "oneShot").length}）。`);
