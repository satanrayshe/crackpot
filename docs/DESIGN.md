# Crackpot design notes

## Goals

1. A game that is fun for one player and better with several.
2. Hidden information that the game cannot work without.
3. Every outcome checkable by the players afterwards.
4. As few wallet prompts as possible: one transaction per guess.

## Rules

- A code has 4 slots. Each slot holds one of 8 symbols. Symbols may repeat. There are 4,096 codes.
- A guess is 4 symbols and costs an ante of 5 CHIP, which goes into the pot.
- Each new pot is seeded with 30 CHIP minted by the game.
- The clue has one value per slot of the guess:
  - `exact`: this symbol is in this slot of the code;
  - `present`: this symbol appears in the code, but not in this slot;
  - `absent`: this symbol does not appear in the code.
- The first player whose perfect guess is proven on-chain receives the whole pot. The code is revealed and the next
  round starts in the same transaction.

The per-slot clue is more generous than the classic two-number Mastermind clue. That is deliberate: every guess is a
transaction, so a round should take 4 to 6 guesses, not 10. A careful player ends a solo round in profit (30 seed
against 5 per guess), and the pot grows when several players race.

## Encrypted state

| Value                       | Type      | Who can decrypt                                     |
| --------------------------- | --------- | --------------------------------------------------- |
| `Round.code[4]`             | `euint8`  | nobody while open; everybody after `settle`         |
| `Attempt.guess[4]`          | `euint8`  | the player who made the guess                       |
| `Attempt.clue`              | `euint8`  | the player who made the guess                       |
| `_cracked[round][player]`   | `ebool`   | nobody; everybody once the player calls `claim`     |
| `Round.pot`                 | `euint64` | nobody (the winner sees it arrive in their balance) |
| CHIP balances and transfers | `euint64` | the holder (ERC-7984)                               |

Access is enforced by the FHEVM ACL. The contract grants itself access to everything it stores and grants the player
access to their own guesses and clue, and to nothing else.

## The comparison

For each slot `i` of the guess the contract computes, on ciphertexts:

```
exact_i   = guess_i == code_i
present_i = exact_i OR (guess_i == code_j for any other slot j)
slot_i    = exact_i + present_i            // 0 absent, 1 present, 2 exact
clue      = slot_0 | slot_1 << 2 | slot_2 << 4 | slot_3 << 6
perfect   = exact_0 AND exact_1 AND exact_2 AND exact_3
```

That is 16 equality checks, 12 ORs, 3 ANDs and the packing, well inside the per-transaction HCU limit. A symbol outside
`0..7` simply never matches.

## Paying for a guess

ERC-7984 transfers do not revert on insufficient balance: they move an encrypted zero, otherwise balances would leak
through reverts. The game therefore reads the encrypted amount the token reports as transferred and computes
`funded = (transferred == ANTE)`. The stored clue is `select(funded, clue, 0xFF)` and the win flag is
`perfect AND funded`. An unfunded guess gives the player a "not paid" marker and gives observers nothing.

## Winning

The contract cannot branch on an encrypted boolean, so a win is settled in two steps.

1. `claim()`: the player asks for their `cracked` flag to be made publicly decryptable. This reveals a single bit about
   a single player, chosen by that player.
2. `settle(player, cleartext, proof)`: anyone submits the decrypted flag with the KMS signatures. The contract checks
   them with `FHE.checkSignatures`, requires the flag to be true, transfers the encrypted pot to the winner, makes the
   code publicly decryptable and opens the next round.

If two players crack the same code, the first `settle` transaction wins. Calling `claim` without a perfect guess only
reveals that the caller has not won.

## Randomness

The code is drawn with `FHE.randEuint8(8)`, once per slot, in the transaction that opens the round. The upper bound is a
power of two, so no modulo bias is introduced. The value is produced inside the FHE coprocessor and is never available
in the clear to the transaction sender, the block proposer or the contract.

Because the code is revealed when the round ends, players can confirm after the fact that:

- the code is a valid code;
- every clue they received equals `clue(guess, code)` (the app does this in "Audit my clues");
- the winner's guess count and the settlement are on-chain.

## What is public

- The set of players in a round and how many guesses each has made.
- An upper bound on the pot: `30 + 5 * guesses`. The real pot is lower only if someone guessed without chips.
- The result of a claim.

## Trust assumptions and limits

- Confidentiality relies on the Zama Protocol: the FHE scheme, the coprocessors that execute the operations and the
  threshold KMS that holds the decryption key. A colluding threshold of KMS nodes could decrypt the code.
- The chips are play money with a public faucet. There is nothing to gain from sybil accounts beyond more guesses.
- A player with enough chips can brute-force a round in at most 4,096 guesses. With real stakes the ante and seed would
  have to be priced against that.
- A round stays open until someone cracks it. There is no timeout.
- The contracts are not upgradeable and have no owner or admin functions.
- The code has not been audited.

## Frontend notes

- Reads go through a public Sepolia RPC so the page works before a wallet is connected.
- Guesses are encrypted in a Web Worker by the Zama SDK. The app is served cross-origin isolated so the WASM runtime can
  use several threads.
- Decryption of the player's own values uses one EIP-712 permit covering the game and the token. The SDK caches it, so
  the wallet is asked once, not on every clue.
- A guess is one transaction. Winning takes two more: `claim` and `settle`.
