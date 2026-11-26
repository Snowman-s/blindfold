import type { GameDocs } from "../types";
import { CARDS } from "./cards";
import type { Cond, Op } from "./model";
import { condText } from "./text";
import { DECK_SIZE, LEAGUE_ROUNDS, MAX_PLAYERS, MIN_PLAYERS, PACK_SIZE, PACKS, TWO_PLAYER_DRAFT_SEATS } from "./league";
import { FIELD_LIMIT, INCOME_C, PASS_GET, ROUNDS, START } from "./match";

/**
 * GET /games/draftcards/rules で配る説明。エンジンは league.ts（流れ）と match.ts（1 試合）、英文は text.ts。
 * カードとリソースに意味を持たせないため、意味が漏れる語（体力・通貨・得点・戦い・魔法など）を使わないこと。
 * 時点の規則（いつ数えるか）は claude_doc の仕様の 1 節と 3 節。食い違ったらコードに合わせる。
 */

const NAMING = [
  "### Name everything before you play",
  "This game deliberately gives its cards and resources no names: cards are only `#101`, `#102`, ..., resources are only `A`, `B` and `C`, and these rules say what they do, never what they are. Before building a client, we very strongly recommend choosing a theme of your own (choose it freely: do not let what the cards do decide the theme for you), giving every card in the catalog a meaningful name (and ideally an illustration) within that theme, and giving each resource a name, so that players can follow the game. Different clients will come up with different names; that is intended.",
  "",
  "Generate the names once and keep them, keyed by card `id` and resource letter, and reuse them in every game. Card ids are permanent: a published card never changes under the same `id`, and a retired `id` is never reused, so your names stay valid across `rulesVersion` changes. New cards get new ids; name those when they appear. Store each card's JSON next to its name if you want to double-check this.",
];

/** カードの読み方。GameDefinition.catalog の docs として、カードの schema・一覧と一緒に配る。 */
export const catalogDocs = [
  "Each card is a JSON object. The catalog lists every card that can appear; a game uses a random part of it.",
  "",
  "- `id`: the card's number, used in actions and in the view. Permanent: a published card never changes under the same `id`, and a retired `id` is never reused. It has no rule meaning.",
  "- `kind`: `rule` or `oneShot`. A one-shot card resolves once and is gone. A rule card resolves once (its \"When this resolves\" sentence, if any) and then enters your field, where its \"While this is in your field\" sentence applies until it leaves.",
  '- `cost`: what you pay when the card resolves, for example `{ "C": 2 }`. Missing keys cost nothing; `{}` is free. The cost of a card is the sum of its printed values ("a card that costs 3 or more" uses this sum).',
  "- `speed`: `fast` or `normal`. Fast cards resolve before normal cards. Every rule card is normal.",
  '- `chooses`: `none`, or `card`: you name a card in your opponent\'s field with `target` when you play it (then "the target card" in its text means that card).',
  "- `bends`: for rule cards, which part of the rules the card changes (`income`, `pass`, `cost`, `score`, `hand`, `protect`, `leave`, `attack`, `roundEnd`). A field holds at most one card per value. `null` for one-shot cards.",
  "- `stay`: for rule cards, how many rounds the card stays after the round it entered: it leaves at the end of the last of them. `null`: no time limit (it stays until something makes it leave). Always `null` for one-shot cards.",
  "- `text`: what the card does, in English sentences. Each element is one timing: \"When this resolves, ...\" (once, when it resolves) or \"While this is in your field, ...\" (rule cards, while in your field). The text is the whole truth about the card; the other fields only tell you how to play it and are already reflected in the text.",
  "",
  "Every card's text uses only the words defined under **Terms** in the rules. `you` is always the card's owner.",
].join("\n");

const TERMS = [
  "### Terms",
  "Card texts use these words with exactly these meanings:",
  "- **you**: the card's owner. **your opponent**: the other player in your match.",
  "- **cost modifiers** (\"your cards cost 1 C less\" and the like): all of them are added together first, and then a cost never goes below 0.",
  "- **lose**: a player never loses more than they have. In one step, losses caused by the opponent's cards are counted first and then the player's own. **take N X from your opponent**: your opponent loses up to N X, and you get exactly what they lost. Anything a player **gets** is added after all the losses of that step.",
  "- **after paying**: after both players have paid for the cards of that step.",
  "- **made you lose**: what effects of your opponent's cards (field cards included) made you lose. Costs are not included. **a card your opponent played** means only the card they played, not their field cards.",
  "- **change a player**: change that player's resources, field or hand.",
  "- **played a card**: chose to play it this round. A card that was stopped, sent back to the hand or not paid for still counts as played.",
  "- **costs N or more**: the printed cost, all resources added together.",
  "- **this round** includes its end (\"At the end of this round\"). **the previous round**: the round just before this one (in the first round, conditions about it are never met).",
  "- **protected**: every change your opponent's cards would make to you is stopped, including things they would give you and changes to your field. A one-shot card that makes you protected does so from the end of its step: a fast card's protection does not stop the opponent's fast card in the same step, but stops their normal card. **your protection stopped a card**: it stopped at least one change of that card.",
  "- **ignore protection**: those cards' changes are not stopped by protection.",
  "- **a card with a time limit**: a field card whose `stay` is not `null`.",
  "- **the smaller of two numbers: X, and Y plus Z**: min(X, Y + Z).",
];

/** catalog の札が使う条件（英文）。docs の一覧がカードとずれないように、IR から集める。 */
function conditionsInCatalog(): string[] {
  const out = new Set<string>();
  const walk = (ops: Op[]) => {
    for (const o of ops) {
      if (o.op === "if") {
        out.add(condText(o.cond));
        walk(o.then);
        walk(o.else ?? []);
      } else if (o.op === "later") walk(o.ops);
    }
  };
  for (const c of CARDS) {
    walk(c.resolves);
    if (c.kind !== "rule") continue;
    const r = c.rule;
    if (r.k === "roundEnd") {
      out.add(condText(r.cond as Cond));
      walk(r.ops);
    } else if (r.k === "leave.another" || r.k === "leave.expired") walk(r.ops);
  }
  return [...out].sort();
}

const SENTENCES = [
  "### Sentence forms",
  "Card texts are built from a small set of sentence forms:",
  '- **"When this resolves, ..."** happens once, when the card resolves (after its cost is paid). **"While this is in your field, ..."** (rule cards) applies for as long as the card is in your field and is not suppressed.',
  '- **"At the end of this round, ..."** and **"At the start of the next round, ..."** inside a "When this resolves" text happen once, later, at that moment. Their conditions are checked then.',
  '- Field-card timings: **"at the start of each round"** (with income), **"when you pass"** (in the pass step), **"at the end of each round, if ..."**, **"when another card leaves your field"**, **"when a card leaves your field because its time limit ran out"**, and **"at the end of the game"** (after the last round, before scores are counted).',
  '- **"If X, ... Otherwise, ..."**: X is checked when that sentence happens. A sentence starting with "If" that follows another sentence is checked on its own.',
  '- **"N more X"**: in addition to what the same card already gives. **"for each ..."**: counted when the sentence happens. **"(at most N)"** limits the amount; **"(counting at most N)"** limits the count.',
  '- **"the target card leaves its field"** and **"the target card does nothing until the end of the next round"** act on the card named by `target`; if it is no longer there, they do nothing.',
  "- **\"it does nothing and goes back to their hand\"**: the opponent's card is not paid for and stays playable in a later round.",
  "",
  "These are all the conditions the cards in the catalog use (\"this round\" and \"the previous round\" are defined under Terms):",
  ...conditionsInCatalog().map((t) => `- ${t}`),
];

export const docs: GameDocs = {
  summary:
    `A ${MIN_PLAYERS}-${MAX_PLAYERS} player card game where nothing has a name. Draft ${PACKS * PACK_SIZE} numbered cards from packs passed around the table, ` +
    `then play a round-robin of one-on-one matches: before each match pick ${DECK_SIZE} of them, and play them over ${ROUNDS} rounds. ` +
    "Card effects are written as English sentences; the resources are just A, B and C.",
  rules: [
    ...NAMING,
    "",
    "### Overview",
    `1. **Draft:** everyone builds a pool of ${PACKS * PACK_SIZE} cards from packs passed around the table.`,
    `2. **League:** a round-robin of one-on-one matches over ${LEAGUE_ROUNDS} league rounds. Before each match, both players choose ${DECK_SIZE} cards from their pool as their hand for that match.`,
    "3. **Ranking:** by wins, then by the sum of match scores.",
    "",
    "Every card that can appear is in the catalog (`catalog` in `GET /games/draftcards/rules`, with a guide to reading a card). Within one game no card appears twice, so a number always means one card.",
    "",
    "### Turns",
    "Every pick, every deck choice and every round of a match is one simultaneous turn: everyone who must act is in `currentPlayers`, nobody sees the others' choices until all of them have acted, and then the turn resolves for everyone at once.",
    "With 4 players both matches of a league round run side by side and resolve together: a round of one match resolves only when the players of both matches have acted.",
    "",
    "### Draft",
    `- There are ${PACKS} packs of ${PACK_SIZE} cards per seat, drawn at random from the catalog. You see only the pack you hold (\`pack\` in the view).`,
    '- Everyone picks one card from the pack they hold: `{ "type": "pick", "card": 123 }`. Then every pack passes on: the first pack to the next seat in `players` order, the second pack the other way.',
    `- When a pack holds one card, it is taken automatically. So there are ${PACK_SIZE - 1} picks per pack, and everyone ends with ${PACKS * PACK_SIZE} cards in \`pool\`.`,
    `- With 2 players the draft has ${TWO_PLAYER_DRAFT_SEATS} seats: you, an empty seat, your opponent, an empty seat. The empty seats take a random card each time, so when a pack comes back you cannot tell exactly what your opponent took.`,
    "- Nobody sees what the others picked.",
    "",
    "### League",
    `- With 4 players: ${LEAGUE_ROUNDS} league rounds, two matches in each, so everyone plays everyone once.`,
    `- With 3 players: ${LEAGUE_ROUNDS} league rounds of one match; the third player sits out that league round (they are not in \`currentPlayers\`).`,
    `- With 2 players: a best of ${LEAGUE_ROUNDS}. The series ends as soon as one player is ahead by more wins than there are matches left (for example after 2 wins to 0).`,
    "- `pairings` in the view is the whole schedule.",
    `- **Deck choice:** before each match, both players send \`{ "type": "deck", "cards": [...] }\` with ${DECK_SIZE} different cards from their pool. Those cards are their hand for that match. Each match starts from scratch, and any ${DECK_SIZE} cards may be chosen each time.`,
    "",
    "### A match",
    `Each player starts with A = ${START.A}, B = ${START.B} and C = ${START.C}, an empty field and the ${DECK_SIZE} cards of their deck in hand. A match has ${ROUNDS} rounds. Each round:`,
    `1. **Start of the round:** each player gets ${INCOME_C} C (income; field rules can change it), then effects that wait for "the start of the next round" happen.`,
    '2. **Act:** both players at once either play one card from their hand (`{ "type": "play", "card": 123 }`, with `"target": 145` for a card with `chooses: "card"`: a card in your opponent\'s field) or pass (`{ "type": "pass" }`). You may play a card even if you cannot pay for it now; it is paid when it resolves.',
    "3. **Resolve**, in four steps:",
    `   1. **Passes:** a player who passed gets ${PASS_GET.A} A and ${PASS_GET.B} B (field rules can change it). The cards stay in hand.`,
    "   2. **Fast cards**, then 3. **normal cards.** In each of these steps, the cards of that speed resolve: first both players pay their card's cost (after cost modifiers), then each card's effects are worked out from the same state after both have paid, and all the changes of the step are applied together (see **lose** and **get** under Terms). A card whose cost cannot be paid does nothing and leaves the hand; but if the opponent's card raised its cost, it goes back to the hand instead. A card that resolved leaves the hand: a one-shot card is gone, and a rule card enters its owner's field at the end of that step.",
    '   4. **End of the round:** first the "at the end of each round" sentences of field cards, then the effects that wait for "the end of this round". Then time limits run down: each field card with a time limit that entered before this round has one round less, and leaves when none is left.',
    `- **Field:** at most ${FIELD_LIMIT} cards. When a rule card enters, a card in that field with the same \`bends\` leaves; otherwise, if the field already has ${FIELD_LIMIT} cards, the oldest one leaves. Fields are public.`,
    `- **End of the match:** after round ${ROUNDS}, the "at the end of the game" sentences of field cards happen (they read the cards left in hand). Then each player\'s **score** is min(A, B), changed by field cards and effects like "your score at the end of this match is N higher". C is never part of the score.`,
    "- The higher score wins the match. If the scores are equal, the higher A + B wins; if those are equal too, the match is a draw.",
    "",
    ...TERMS,
    "",
    ...SENTENCES,
    "",
    "### Ranking",
    "- Players are ranked by wins (a draw counts as half a win), then by `points`, the sum of their match scores. Players still tied share the place. The best-ranked players are the winners; `scores` in the result is each player's wins.",
    "- Players who left the game always rank below every remaining player (a player who left later ranks above one who left earlier).",
    "",
    "### Leaving the game",
    "- **Timeout:** a player who does not act before the deadline is out at once (`timedOut`). **Resign:** the player is out at once (`resigned`), at any time.",
    "- The match they were playing or about to play ends as a **walkover**: their opponent wins it, and it adds no points to anyone. Every later match of theirs is a walkover too.",
    "- If they leave during the draft, their seat keeps taking a random card so the packs keep moving.",
    "- When only one player is left, that player wins at once. If everyone left at the same moment, there is no winner.",
    "",
    "### Notes",
    `- Quick match and \`options.autoStart\` wait until the room is full, which is ${MAX_PLAYERS} players by default. For a smaller game pass \`options.seats\` (for example \`{"game":"draftcards","options":{"seats":2}}\`).`,
    "- This game does not list legal moves. During a match, any card in `hand` may be played (a card with `chooses: \"card\"` only when your opponent has a field card to target), and passing is always allowed.",
  ].join("\n"),
  view: [
    "- `phase`: `draft`, `deck` (choosing decks for the coming matches), `match` or `over`.",
    "- `players`: all player IDs in seat order. `out`: player ID -> `resigned` | `timedOut` for players who left.",
    "- `draft`: during the draft, `{ pack, pick }` (both from 1); `null` otherwise.",
    `- \`leagueRound\`: the current league round (1-${LEAGUE_ROUNDS}); 0 during the draft. \`pairings\`: for each league round, the pairs that play each other.`,
    "- `standings`: player ID -> `{ wins, points, matches }` so far. `results`: every finished match in order, `{ leagueRound, players, scores, winner, walkover }` (`scores` in the order of `players`, `null` for a walkover; `winner` is `null` for a draw).",
    "- `seen`: player ID -> every card that player has played in this game, in any match (ascending). It is the part of their pool that has been revealed.",
    "- `tables`: the matches of the current league round. Each is:",
    "  - `players`, `done` (the match is over), `round` (the current round from 1; the last round once it is over; `null` while decks are being chosen).",
    "  - `ready`: player ID -> whether that player has acted this turn (chosen a deck, or sent this round's move). What they sent stays hidden until the turn resolves.",
    "  - `sides`: player ID -> that player's public side of the match, or `null` while decks are being chosen: `A`, `B`, `C`; `score` (what their score would be if the match ended now, before the end-of-game sentences; after the match, the final score); `handCount`; `field`; `scoreBonus`, `heavyPlayed` and `stoppedRounds` (the counts that some cards read); `played` (cards played in this match, in order).",
    "  - Each `field` card is `{ card, roundsLeft, entered, suppressedUntil }`, oldest first. `roundsLeft` is the card's remaining time (what card texts call \"rounds left\"): it goes down by 1 at the end of each round after the round it `entered`, and the card leaves when it reaches 0 (with a card that makes field cards stay 1 round longer, when it would go below 0); `null` without a time limit. `suppressedUntil`: the round until whose end the card does nothing (`5` also when it does nothing until the end of the game), or `null`.",
    "  - `lastRound`: what happened in the last resolved round of this match, or `null`: `{ round, sides }`, with for each player `{ passed, played, returned, unpaid, protectedByCard, stopped, lost, leftField }`. `played` is `{ card, target }` or `null`. `returned`: the card did nothing and went back to the hand. `unpaid`: it could not be paid and did nothing. `stopped`: the opponent's cards that this player's protection stopped. `lost`: what the opponent's cards made this player lose. `leftField`: cards that left this player's field.",
    "- `previousTables`: the matches of the previous league round, in the same shape, as they ended (their last `lastRound` and final scores). Empty until the first league round ends.",
    "- Players only:",
    "  - `pack`: during the draft, the pack you hold (ascending); empty otherwise.",
    "  - `pool`: every card you have drafted (ascending).",
    "  - `deck`: the deck you chose for this league round (ascending), or `null`.",
    "  - `hand`: your hand in the current match, ascending, each `{ card, cost }`. `cost` is what it costs you now after the rules in your field; your opponent's card may still raise it this round.",
    "  - `sent`: what you have sent this turn and is not yet revealed, or `null`.",
    "",
    "Viewpoints: a player sees their own `pack`, `pool`, `deck`, `hand` and `sent`. Nobody, spectators included, sees anyone else's pack, pool, deck, hand or unrevealed move; everything else is the same for everyone.",
  ].join("\n"),
  examples: [
    { action: { type: "pick", card: 123 }, meaning: "Keep card #123 from the pack you hold; the rest of the pack passes on" },
    { action: { type: "deck", cards: [101, 109, 138, 157, 169, 183, 186] }, meaning: `Use these ${DECK_SIZE} cards from your pool as your hand for the coming match` },
    { action: { type: "play", card: 157 }, meaning: 'Play card #157 (a card with `chooses: "none"`)' },
    { action: { type: "play", card: 153, target: 129 }, meaning: "Play card #153 on card #129 in your opponent's field" },
    { action: { type: "pass" }, meaning: `Play nothing this round and get ${PASS_GET.A} A and ${PASS_GET.B} B` },
  ],
};
