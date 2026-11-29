import { z } from "zod";
import { DECK_SIZE, LEAGUE_ROUNDS, PACK_SIZE, PACKS } from "./league";
import { FIELD_LIMIT, ROUNDS } from "./match";
import { BENDS, SPEEDS } from "./model";

/** draftcards の action・view・カードの形（/games/draftcards/rules で JSON Schema として配る）。 */

const cardId = z.number().int().min(101);

export const actionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("pick"),
    card: cardId.describe("During the draft: a card in `pack` to keep"),
  }),
  z.strictObject({
    type: z.literal("deck"),
    cards: z
      .array(cardId)
      .length(DECK_SIZE)
      .describe(`Before each match: ${DECK_SIZE} different cards from your \`pool\`. They are your hand for that match`),
  }),
  z.strictObject({
    type: z.literal("pass"),
  }),
  z.strictObject({
    type: z.literal("play"),
    card: cardId.describe("During a match: a card in your `hand`"),
    target: cardId
      .optional()
      .describe('Required when the card has `chooses: "card"` (and not allowed otherwise): a card in your opponent\'s field'),
  }),
]);
export type DraftCardsAction = z.infer<typeof actionSchema>;

const pidMap = <T extends z.ZodType>(v: T) => z.record(z.string(), v);
const amounts = z.strictObject({
  A: z.number().int().min(0),
  B: z.number().int().min(0),
  C: z.number().int().min(0),
});
const matchRound = z.number().int().min(1).max(ROUNDS);

const fieldCard = z.strictObject({
  card: cardId,
  roundsLeft: z
    .number()
    .int()
    .min(0)
    .nullable()
    .describe(
      "The card's remaining time (what card texts call \"rounds left\"). It goes down by 1 at the end of each round after the one it entered, and the card leaves when it reaches 0. null: no time limit",
    ),
  entered: matchRound.describe("The round it entered the field"),
  suppressedUntil: matchRound
    .nullable()
    .describe("If it does nothing for now, the round until whose end it does nothing (5 also when it does nothing until the end of the game); null if it works as usual"),
});

const side = z.strictObject({
  A: z.number().int().min(0),
  B: z.number().int().min(0),
  C: z.number().int().min(0),
  score: z.number().int().describe("Score if the match ended now (after the match is over: the final score)"),
  handCount: z.number().int().min(0),
  field: z.array(fieldCard).max(FIELD_LIMIT).describe("Field cards, oldest first"),
  scoreBonus: z.number().int().min(0).describe("Points added to the score by cards like \"your score at the end of this match is N higher\""),
  heavyPlayed: z.number().int().min(0).describe("Cards that cost 3 or more played in this match"),
  stoppedRounds: z.number().int().min(0).describe("Rounds of this match in which this player's protection stopped a card of the opponent's"),
  played: z.array(cardId).describe("Cards played in this match, in order"),
});

const roundRecord = z.strictObject({
  passed: z.boolean(),
  played: z
    .strictObject({ card: cardId, target: cardId.nullable() })
    .nullable()
    .describe("The card this player played (null if they passed)"),
  returned: z.boolean().describe("The played card did nothing and went back to the hand (stopped by the opponent's card, or could not pay a raised cost)"),
  unpaid: z.boolean().describe("The played card could not be paid: nothing happened and it left the hand"),
  protectedByCard: z.boolean().describe("A one-shot card made this player protected this round"),
  stopped: z.array(cardId).describe("Cards of the opponent's that this player's protection stopped this round"),
  lost: amounts.describe("What the opponent's cards (field cards included) made this player lose this round"),
  leftField: z.array(cardId).describe("Cards that left this player's field this round"),
});

const table = z.strictObject({
  players: z.tuple([z.string(), z.string()]),
  done: z.boolean().describe("The match is over (finished, or decided as a walkover)"),
  round: matchRound.nullable().describe("The current round of the match (the last round once it is over); null while decks are being chosen"),
  ready: pidMap(z.boolean()).describe("Player ID -> whether that player has already acted this turn (chosen a deck, or sent this round's move)"),
  sides: pidMap(side).nullable().describe("Player ID -> that player's side of the match (public); null while decks are being chosen"),
  lastRound: z
    .strictObject({
      round: matchRound,
      sides: pidMap(roundRecord),
    })
    .nullable()
    .describe("What happened in the last resolved round of this match; null before the first round is resolved"),
});

const result = z.strictObject({
  leagueRound: z.number().int().min(1).max(LEAGUE_ROUNDS),
  players: z.tuple([z.string(), z.string()]),
  scores: z.tuple([z.number().int(), z.number().int()]).nullable().describe("Match scores in the order of `players`; null for a walkover"),
  winner: z.string().nullable().describe("null: a draw (or a walkover where both players had left)"),
  walkover: z.boolean().describe("Decided because a player had left, without playing"),
});

const handCard = z.strictObject({
  card: cardId,
  cost: amounts.describe("What it costs you now, after the rules in your field (your opponent's card may still raise it this round)"),
});

export const viewSchema = z.strictObject({
  phase: z.enum(["draft", "deck", "match", "over"]).describe("draft; deck: choosing decks for the next match; match: playing; over"),
  players: z.array(z.string()).describe("All player IDs in seat order"),
  out: pidMap(z.enum(["resigned", "timedOut"])).describe("Player ID -> why that player left the game"),
  draft: z
    .strictObject({
      pack: z.number().int().min(1).max(PACKS),
      pick: z
        .number()
        .int()
        .min(1)
        .max(PACK_SIZE - 1),
    })
    .nullable()
    .describe("During the draft, which pack and which pick of it (both from 1); null otherwise"),
  leagueRound: z.number().int().min(0).max(LEAGUE_ROUNDS).describe("Current league round from 1; 0 during the draft"),
  pairings: z
    .array(z.array(z.tuple([z.string(), z.string()])))
    .describe("The schedule: for each league round, the pairs that play each other"),
  standings: pidMap(
    z.strictObject({
      wins: z.number().min(0).describe("1 per win, 0.5 per draw"),
      points: z.number().int().describe("Sum of this player's match scores (walkovers add nothing)"),
      matches: z.number().int().min(0),
    }),
  ),
  results: z.array(result).describe("Every finished match, in order"),
  seen: pidMap(z.array(cardId)).describe("Player ID -> every card that player has played in this game (ascending, no repeats)"),
  tables: z.array(table).describe("The matches of the current league round"),
  previousTables: z.array(table).describe("The matches of the previous league round, as they ended (empty before the first league round ends)"),
  pack: z.array(cardId).optional().describe("Players only: during the draft, the cards in the pack you hold now (ascending); empty otherwise"),
  pool: z.array(cardId).optional().describe("Players only: the cards you have drafted (ascending)"),
  deck: z.array(cardId).nullable().optional().describe("Players only: the deck you chose for this league round's match (ascending); null if none yet"),
  hand: z.array(handCard).optional().describe("Players only: the cards in your hand in the current match (ascending); empty outside a match"),
  sent: actionSchema.nullable().optional().describe("Players only: what you have sent this turn (not yet revealed to the others); null if nothing"),
});

/** カタログの 1 枚（公開する形）。 */
export const cardSchema = z.strictObject({
  id: cardId.describe("The card's number. Permanent: never reused"),
  kind: z.enum(["rule", "oneShot"]).describe("rule: enters your field when it resolves; oneShot: used once"),
  cost: z
    .strictObject({ A: z.number().int().min(1).optional(), B: z.number().int().min(1).optional(), C: z.number().int().min(1).optional() })
    .describe("Printed cost. Missing keys cost nothing"),
  speed: z.enum(SPEEDS).describe("fast cards resolve before normal cards"),
  chooses: z.enum(["none", "card"]).describe('card: the action needs `target`, a card in your opponent\'s field'),
  bends: z.enum(BENDS).nullable().describe("Rule cards: which part of the rules the card changes (one card per value in a field). null for one-shot cards"),
  stay: z.number().int().min(1).nullable().describe("Rule cards: rounds it stays in the field after the round it entered; null: no time limit (always null for one-shot cards)"),
  text: z.array(z.string()).describe("What the card does, one sentence group per timing"),
});
export type PublicCard = z.infer<typeof cardSchema>;
