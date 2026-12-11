# Crackpot

**Crack the code. Take the pot.** A code-breaking race on Ethereum Sepolia where the secret code, every guess, every
clue and the pot itself stay encrypted on-chain with fully homomorphic encryption (FHE).

- **Play:** **DEMO_URL**
- **Game contract:**
  [`0x430c5e9375c4B7579c37A9D406B43C8bbe1C1fEd`](https://sepolia.etherscan.io/address/0x430c5e9375c4B7579c37A9D406B43C8bbe1C1fEd)
- **CHIP token (ERC-7984):**
  [`0x99851b4ef9CA9d36D95a56196DBa4AA3212EB12d`](https://sepolia.etherscan.io/address/0x99851b4ef9CA9d36D95a56196DBa4AA3212EB12d)

> This project is not audited, endorsed or operated by Zama. Use at your own risk.

## The game

Each round the contract draws a secret code: four slots, eight possible symbols per slot, 4,096 combinations. The code
is produced by the FHEVM on-chain random generator and only ever exists as ciphertext. Nobody can read it while the
round is open: not the players, not the deployer, not a validator.

1. Take 100 free chips from the faucet. CHIP is an ERC-7984 confidential token, so your balance is encrypted.
2. Pick four symbols. They are encrypted in your browser and sent as a guess together with a 5 chip ante.
3. The contract compares your encrypted guess with the encrypted code and stores an encrypted clue that only your wallet
   can decrypt. Per slot the clue says: right symbol in the right slot, symbol is in the code but not here, or symbol is
   not in the code.
4. The first player to prove a perfect guess takes the whole pot: a 30 chip seed plus every ante paid in the round.
5. The code is then revealed for everyone to audit and a new round opens immediately.

Other players see that you guessed, and how many times. They never see what you guessed or how close you are.

## Why this needs FHE

On a transparent chain this game cannot exist.

| If this were public    | What breaks                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------- |
| The code               | Anyone reads it from storage and wins on the first guess.                             |
| The guesses            | The contract's answer is public too, so the second player copies the first.           |
| The clues              | Same: everybody solves the puzzle with the union of all clues.                        |
| A commit-reveal scheme | Someone has to know the code to answer guesses: a trusted dealer, who can also cheat. |

With FHE the contract itself is the dealer. It holds a code it cannot read, answers guesses it cannot read, and still
enforces the rules.

| Data                          | Visibility                                                      |
| ----------------------------- | --------------------------------------------------------------- |
| Secret code                   | Encrypted. Publicly decryptable only after the round is settled |
| Guesses and clues             | Encrypted. Decryptable only by the player who made the guess    |
| "Cracked" flag of a player    | Encrypted. Revealed only when that player claims the win        |
| Chip balances, antes, pot     | Encrypted (ERC-7984)                                            |
| Who played, number of guesses | Public                                                          |
| Winner, revealed code         | Public once settled                                             |

## Fairness you can verify

- **Randomness is generated on-chain.** `FHE.randEuint8(8)` is called once per slot when a round opens. The bound is a
  power of two, so the draw is uniform without rejection sampling.
- **The win is proven, not asserted.** `claim()` marks one encrypted boolean as publicly decryptable. `settle()` takes
  the decrypted value and the KMS signatures and checks them on-chain with `FHE.checkSignatures` before paying.
- **The code is revealed after every round.** `settle()` makes the four code handles publicly decryptable. Anyone can
  decrypt them, and `publishCode()` stores the verified cleartext on-chain.
- **Every clue can be audited.** Clues are a deterministic function of guess and code. After the reveal the app
  re-computes each clue you received from your own decrypted guesses ("Audit my clues").
- **No clue without an ante.** ERC-7984 transfers silently move 0 when the balance is too low. The contract checks the
  transferred amount homomorphically and replaces the clue with a "not paid" marker, so free guesses leak nothing.

More detail, including the trust assumptions and known limits, is in [docs/DESIGN.md](docs/DESIGN.md).

## How a guess flows

```mermaid
sequenceDiagram
    participant P as Player (browser)
    participant G as Crackpot contract
    participant T as CHIP token (ERC-7984)
    participant Z as FHE coprocessor and KMS

    P->>P: encrypt 4 symbols, build input proof
    P->>G: guess(handles, proof)
    G->>T: confidentialTransferFrom(player, game, ante)
    T-->>G: encrypted amount actually moved
    G->>G: 16 encrypted equality checks, pack clue, update "cracked" flag
    G-->>Z: (ciphertexts computed off-chain)
    P->>Z: user decryption of own clue (EIP-712 permit)
    Z-->>P: clue, re-encrypted for the player
    Note over P,G: after a perfect guess
    P->>G: claim()  (flag becomes publicly decryptable)
    P->>Z: public decryption of the flag
    Z-->>P: cleartext + KMS signatures
    P->>G: settle(player, cleartext, signatures)
    G->>T: confidentialTransfer(winner, pot)
    G->>G: reveal code, open next round
```

## Contracts

| Contract                                           | Purpose                                                                |
| -------------------------------------------------- | ---------------------------------------------------------------------- |
| [`Crackpot.sol`](contracts/Crackpot.sol)           | Rounds, encrypted code, encrypted comparison, claim and settlement     |
| [`CrackpotChips.sol`](contracts/CrackpotChips.sol) | ERC-7984 confidential play-money token with a faucet, minted pot seeds |

Built with `@fhevm/solidity` 0.11.1 and OpenZeppelin Confidential Contracts 0.5.3, from the official FHEVM Hardhat
template. The frontend uses the Zama SDK (`@zama-fhe/sdk`) for input encryption, user decryption and public decryption.

A guess costs about 4.2M gas on Sepolia: 16 encrypted equality checks, the clue packing and one confidential transfer.

## Run it yourself

Requirements: Node.js 20 or later.

```sh
npm install
npm run compile
npm test            # 25 tests on the local FHEVM mock
npm run lint
```

Deploy your own instance on Sepolia and point the frontend at it:

```sh
export DEPLOYER_PRIVATE_KEY=0x...          # an account with a little Sepolia ETH
export SEPOLIA_RPC_URL=https://...         # optional, a public endpoint is used by default
npx hardhat deploy --network sepolia
npx hardhat export-frontend --network sepolia
npx hardhat crackpot:status --network sepolia
```

Frontend:

```sh
cd frontend
npm install
npm run dev         # http://localhost:5173
npm run build
```

The frontend reads the addresses from `frontend/src/contracts/deployments.json`, which `export-frontend` writes. Set
`VITE_SEPOLIA_RPC_URL` to use your own RPC endpoint for reads.

## Tests

`test/Crackpot.ts` runs against the FHEVM mock and covers:

- round opening: encrypted code inside the alphabet, seeded pot, code not decryptable while open
- the chip faucet, its cooldown and balance privacy
- clue correctness against a reference implementation for a spread of guesses
- ante accounting, and the "no clue without an ante" rule
- access control: a player can decrypt their own guesses and clues, nobody else can
- the claim and settle flow, forged proofs, false claims, third-party relaying and two simultaneous winners
- code publication and forged codes
- a full game solved from decrypted clues alone, and several rounds in a row

## Repository layout

```
contracts/        Crackpot.sol, CrackpotChips.sol
deploy/           hardhat-deploy script
tasks/            export-frontend, crackpot:status, accounts
test/             contract tests and the reference clue implementation
frontend/         Vite + React app (src/lib: chain, FHE and game logic; src/components: UI)
docs/DESIGN.md    confidentiality design, fairness, trust assumptions, limits
```

## License

BSD-3-Clause-Clear, see [LICENSE](LICENSE). Based on the
[FHEVM Hardhat template](https://github.com/zama-ai/fhevm-hardhat-template).
