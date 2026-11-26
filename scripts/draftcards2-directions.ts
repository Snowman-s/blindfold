/**
 * draftcards v2 のドラフトの方向（アーキタイプ）。シミュレーターの集計とドラフト bot だけが使う。
 * カードには持たせない（配るとドラフトの腕の差が消える。設計書 claude_doc/draftcards-cardfile.md 4 節）。
 */

export const DIRECTIONS = ["heavy", "build", "attack", "guard", "punish"] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const DIRECTION_LABEL: Record<Direction, string> = {
  heavy: "重く回す",
  build: "並べる",
  attack: "削る",
  guard: "守る",
  punish: "咎める",
};

const BY_DIRECTION: Record<Direction, string[]> = {
  heavy: ["RP01", "RH01", "RS03", "RS04", "RL02", "RC03", "RC04", "RC07", "RI03", "RI06", "XR03", "FA09", "FA10", "FA11", "FH04", "FK03", "FK04"],
  build: ["RP04", "RH06", "RS01", "RL01", "RI04", "FA08", "FB07", "FB16", "FB26", "FH01"],
  attack: ["RA01", "RA02", "XP04", "XT02", "XT03", "XT04", "XT05", "XT06", "XT07", "XT08", "FA14", "FB12"],
  guard: ["RS05", "RG01", "RG03", "RG04", "RG05", "RR03", "RR06", "XP01", "XP02", "XP03", "XP05", "FB14", "FB23", "RI02"],
  punish: ["RP08", "RR01", "RR02", "RR04", "RR05", "RA03", "XP06", "XP07", "XP08", "FA17", "FB25"],
};

const OF = new Map<string, Direction>();
for (const d of DIRECTIONS) for (const code of BY_DIRECTION[d]) OF.set(code, d);

export const directionOf = (code: string): Direction | null => OF.get(code) ?? null;

/** デッキが寄っている方向（その方向の札が 3 枚以上で、いちばん多いもの）。無ければ null。 */
export function leaning(codes: string[]): Direction | null {
  const n = new Map<Direction, number>();
  for (const c of codes) {
    const d = directionOf(c);
    if (d) n.set(d, (n.get(d) ?? 0) + 1);
  }
  let best: Direction | null = null;
  let bv = 2;
  for (const [d, v] of n) if (v > bv) [best, bv] = [d, v];
  return best;
}
