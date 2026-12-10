import { FhevmType } from "@fhevm/hardhat-plugin";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";

import { Crackpot, CrackpotChips } from "../types";
import { CLUE_PERFECT, CLUE_UNPAID, CODE_LENGTH, SYMBOLS, allCodes, expectedClue } from "./helpers";

const FAR_FUTURE = 2 ** 47;

describe("Crackpot", function () {
  let deployer: HardhatEthersSigner;
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;
  let carol: HardhatEthersSigner;
  let game: Crackpot;
  let chips: CrackpotChips;
  let gameAddress: string;
  let chipsAddress: string;

  /** Reads the secret code with the mock-only debugger. Impossible on a real network. */
  async function peekCode(roundId: bigint | number): Promise<number[]> {
    const info = await game.getRound(roundId);
    const code: number[] = [];
    for (const handle of info.code) code.push(Number(await fhevm.debugger.decryptEuint(FhevmType.euint8, handle)));
    return code;
  }

  async function peekPot(roundId: bigint | number): Promise<bigint> {
    return fhevm.debugger.decryptEuint(FhevmType.euint64, await game.potOf(roundId));
  }

  /** A guess that differs from `code` in at least one slot. */
  function wrongGuess(code: number[]): number[] {
    return [(code[0] + 1) % SYMBOLS, code[1], code[2], code[3]];
  }

  async function join(player: HardhatEthersSigner, withChips = true) {
    if (withChips) await chips.connect(player).claim();
    await chips.connect(player).setOperator(gameAddress, FAR_FUTURE);
  }

  async function submitGuess(player: HardhatEthersSigner, guess: number[]) {
    const input = fhevm.createEncryptedInput(gameAddress, player.address);
    for (const symbol of guess) input.add8(symbol);
    const encrypted = await input.encrypt();
    const tx = await game
      .connect(player)
      .guess(
        encrypted.handles[0],
        encrypted.handles[1],
        encrypted.handles[2],
        encrypted.handles[3],
        encrypted.inputProof,
      );
    return tx.wait();
  }

  async function lastClue(player: HardhatEthersSigner, roundId?: bigint): Promise<number> {
    const attempts = await game.attemptsOf(roundId ?? (await game.currentRound()), player.address);
    const handle = attempts[attempts.length - 1].clue;
    return Number(await fhevm.userDecryptEuint(FhevmType.euint8, handle, gameAddress, player));
  }

  async function balanceOf(player: HardhatEthersSigner): Promise<bigint> {
    const handle = await chips.confidentialBalanceOf(player.address);
    return fhevm.userDecryptEuint(FhevmType.euint64, handle, chipsAddress, player);
  }

  /** claim() + public decryption of the flag + settle(). */
  async function claimAndSettle(player: HardhatEthersSigner, relayer: HardhatEthersSigner = player) {
    await (await game.connect(player).claim()).wait();
    const flag = await game.claimOf(await game.currentRound(), player.address);
    const decrypted = await fhevm.publicDecrypt([flag]);
    return game.connect(relayer).settle(player.address, decrypted.abiEncodedClearValues, decrypted.decryptionProof);
  }

  before(async function () {
    [deployer, alice, bob, carol] = await ethers.getSigners();
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn("This suite needs the local FHEVM mock");
      this.skip();
    }
    game = (await (await ethers.getContractFactory("Crackpot")).connect(deployer).deploy()) as unknown as Crackpot;
    gameAddress = await game.getAddress();
    chipsAddress = await game.chips();
    chips = (await ethers.getContractAt("CrackpotChips", chipsAddress)) as unknown as CrackpotChips;
  });

  describe("deployment", function () {
    it("opens round 1 with an encrypted code and a seeded pot", async function () {
      expect(await game.currentRound()).to.eq(1n);
      const info = await game.getRound(1);
      expect(info.openedAt).to.be.greaterThan(0n);
      expect(info.settledAt).to.eq(0n);
      expect(info.winner).to.eq(ethers.ZeroAddress);
      expect(info.guessCount).to.eq(0n);
      for (const handle of info.code) expect(handle).to.not.eq(ethers.ZeroHash);
      expect(await peekPot(1)).to.eq(await game.SEED());
    });

    it("draws every symbol inside the alphabet", async function () {
      const code = await peekCode(1);
      expect(code).to.have.length(CODE_LENGTH);
      for (const symbol of code) expect(symbol).to.be.within(0, SYMBOLS - 1);
    });

    it("keeps the code private while the round is open", async function () {
      const info = await game.getRound(1);
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, info.code[0], gameAddress, alice)).to.be.rejected;
      await expect(fhevm.publicDecrypt([info.code[0]])).to.be.rejected;
    });

    it("deploys the chip token with the game as minter", async function () {
      expect(await chips.game()).to.eq(gameAddress);
      expect(await chips.symbol()).to.eq("CHIP");
      expect(await chips.decimals()).to.eq(0n);
    });
  });

  describe("chips", function () {
    it("hands out a confidential stack once per cooldown", async function () {
      await expect(chips.connect(alice).claim()).to.emit(chips, "ChipsClaimed").withArgs(alice.address, 100n);
      expect(await balanceOf(alice)).to.eq(100n);

      await expect(chips.connect(alice).claim()).to.be.revertedWithCustomError(chips, "FaucetCoolingDown");
      await time.increase(24 * 60 * 60);
      await chips.connect(alice).claim();
      expect(await balanceOf(alice)).to.eq(200n);
    });

    it("hides balances from other accounts", async function () {
      await chips.connect(alice).claim();
      const handle = await chips.confidentialBalanceOf(alice.address);
      await expect(fhevm.userDecryptEuint(FhevmType.euint64, handle, chipsAddress, bob)).to.be.rejected;
    });

    it("only lets the game mint pot seeds", async function () {
      await expect(chips.connect(alice).mintSeed(1_000_000)).to.be.revertedWithCustomError(chips, "OnlyGame");
    });
  });

  describe("guessing", function () {
    it("requires the game to be an operator on the player's chips", async function () {
      await chips.connect(alice).claim();
      const input = fhevm.createEncryptedInput(gameAddress, alice.address);
      for (let i = 0; i < CODE_LENGTH; i++) input.add8(0);
      const encrypted = await input.encrypt();
      await expect(
        game
          .connect(alice)
          .guess(
            encrypted.handles[0],
            encrypted.handles[1],
            encrypted.handles[2],
            encrypted.handles[3],
            encrypted.inputProof,
          ),
      ).to.be.revertedWithCustomError(chips, "ERC7984UnauthorizedSpender");
    });

    it("returns the right clue for a spread of guesses", async function () {
      await join(alice);
      const code = await peekCode(1);
      const guesses = [
        [0, 0, 0, 0],
        [7, 6, 5, 4],
        [code[1], code[0], code[3], code[2]],
        [code[0], code[1], (code[2] + 3) % SYMBOLS, (code[3] + 5) % SYMBOLS],
        [code[3], code[3], code[3], code[3]],
        wrongGuess(code),
      ];
      for (const guess of guesses) {
        await submitGuess(alice, guess);
        expect(await lastClue(alice), `guess ${guess} against ${code}`).to.eq(expectedClue(guess, code));
      }
      expect((await game.getRound(1)).guessCount).to.eq(BigInt(guesses.length));
    });

    it("moves the ante from the player to the pot", async function () {
      await join(alice);
      const code = await peekCode(1);
      await submitGuess(alice, wrongGuess(code));
      await submitGuess(alice, wrongGuess(code));
      expect(await balanceOf(alice)).to.eq(90n);
      expect(await peekPot(1)).to.eq(40n);
    });

    it("lets the player, and only the player, decrypt their guesses and clues", async function () {
      await join(alice);
      await join(bob);
      const guess = [1, 2, 3, 4];
      await expect(submitGuess(alice, guess)).to.not.be.rejected;
      const [attempt] = await game.attemptsOf(1, alice.address);

      for (let i = 0; i < CODE_LENGTH; i++) {
        expect(await fhevm.userDecryptEuint(FhevmType.euint8, attempt.guess[i], gameAddress, alice)).to.eq(
          BigInt(guess[i]),
        );
      }
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, attempt.clue, gameAddress, bob)).to.be.rejected;
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, attempt.guess[0], gameAddress, bob)).to.be.rejected;
      await expect(fhevm.publicDecrypt([attempt.clue])).to.be.rejected;
    });

    it("tracks players and public guess counts", async function () {
      await join(alice);
      await join(bob);
      await submitGuess(alice, [0, 1, 2, 3]);
      await submitGuess(bob, [4, 5, 6, 7]);
      const receipt = await submitGuess(alice, [3, 2, 1, 0]);
      const [players, counts] = await game.playersOf(1);
      expect(players).to.deep.eq([alice.address, bob.address]);
      expect(counts).to.deep.eq([2n, 1n]);
      await expect(receipt).to.emit(game, "GuessSubmitted").withArgs(1n, alice.address, 1n);
    });

    it("treats out-of-range symbols as absent", async function () {
      await join(alice);
      await submitGuess(alice, [200, 201, 202, 203]);
      expect(await lastClue(alice)).to.eq(0);
    });

    it("gives no information when the ante cannot be paid", async function () {
      await join(carol, false); // operator set, but no chips
      const code = await peekCode(1);
      await submitGuess(carol, code);
      expect(await lastClue(carol)).to.eq(CLUE_UNPAID);
      expect(await peekPot(1)).to.eq(await game.SEED());
      await expect(claimAndSettle(carol)).to.be.revertedWithCustomError(game, "NotCracked");
      expect(await game.currentRound()).to.eq(1n);
    });
  });

  describe("winning", function () {
    it("pays the pot, reveals the code and opens the next round", async function () {
      await join(alice);
      await join(bob);
      const code = await peekCode(1);
      await submitGuess(bob, wrongGuess(code));
      await submitGuess(alice, wrongGuess(code));
      await submitGuess(alice, code);
      expect(await lastClue(alice)).to.eq(CLUE_PERFECT);

      await expect(claimAndSettle(alice)).to.emit(game, "RoundSettled").withArgs(1n, alice.address, 2n, 3n);

      // 100 claimed - 2 antes + (30 seed + 3 antes)
      expect(await balanceOf(alice)).to.eq(135n);
      expect(await balanceOf(bob)).to.eq(95n);
      expect(await game.wins(alice.address)).to.eq(1n);

      const settled = await game.getRound(1);
      expect(settled.winner).to.eq(alice.address);
      expect(settled.winnerGuesses).to.eq(2n);
      expect(settled.settledAt).to.be.greaterThan(0n);

      expect(await game.currentRound()).to.eq(2n);
      const next = await game.getRound(2);
      expect(next.code).to.not.deep.eq(settled.code);
      expect(await peekPot(2)).to.eq(await game.SEED());
    });

    it("lets anyone verify and publish the revealed code", async function () {
      await join(alice);
      const code = await peekCode(1);
      await submitGuess(alice, code);
      await claimAndSettle(alice);

      const info = await game.getRound(1);
      const decrypted = await fhevm.publicDecrypt([...info.code]);
      await expect(game.connect(bob).publishCode(1, decrypted.abiEncodedClearValues, decrypted.decryptionProof))
        .to.emit(game, "CodePublished")
        .withArgs(1n, code);

      const published = await game.getRound(1);
      expect(published.codePublished).to.eq(true);
      expect(published.clearCode.map(Number)).to.deep.eq(code);
      await expect(
        game.publishCode(1, decrypted.abiEncodedClearValues, decrypted.decryptionProof),
      ).to.be.revertedWithCustomError(game, "CodeAlreadyPublished");
    });

    it("rejects a forged code", async function () {
      await join(alice);
      const code = await peekCode(1);
      await submitGuess(alice, code);
      await claimAndSettle(alice);

      const info = await game.getRound(1);
      const decrypted = await fhevm.publicDecrypt([...info.code]);
      const forged = ethers.AbiCoder.defaultAbiCoder().encode(
        ["uint8", "uint8", "uint8", "uint8"],
        [(code[0] + 1) % SYMBOLS, code[1], code[2], code[3]],
      );
      await expect(game.publishCode(1, forged, decrypted.decryptionProof)).to.be.reverted;
    });

    it("does not publish the code of an open round", async function () {
      await expect(game.publishCode(1, "0x", "0x")).to.be.revertedWithCustomError(game, "RoundNotSettled");
    });

    it("rejects a claim that was never made, and a player who never guessed", async function () {
      await expect(game.connect(alice).claim()).to.be.revertedWithCustomError(game, "NothingToClaim");
      await expect(game.settle(alice.address, "0x", "0x")).to.be.revertedWithCustomError(game, "NoPendingClaim");
    });

    it("rejects a wrong guess presented as a win", async function () {
      await join(alice);
      const code = await peekCode(1);
      await submitGuess(alice, wrongGuess(code));
      await expect(claimAndSettle(alice)).to.be.revertedWithCustomError(game, "NotCracked");

      // Lying about the decrypted flag fails signature verification.
      const flag = await game.claimOf(1, alice.address);
      const decrypted = await fhevm.publicDecrypt([flag]);
      const lie = ethers.AbiCoder.defaultAbiCoder().encode(["bool"], [true]);
      await expect(game.settle(alice.address, lie, decrypted.decryptionProof)).to.be.reverted;
      expect(await game.currentRound()).to.eq(1n);
    });

    it("keeps a win claimable after further guesses", async function () {
      await join(alice);
      const code = await peekCode(1);
      await submitGuess(alice, code);
      await submitGuess(alice, wrongGuess(code));
      await expect(claimAndSettle(alice)).to.emit(game, "RoundSettled");
    });

    it("lets a third party relay the settlement", async function () {
      await join(alice);
      const code = await peekCode(1);
      await submitGuess(alice, code);
      await expect(claimAndSettle(alice, bob)).to.emit(game, "RoundSettled");
      expect((await game.getRound(1)).winner).to.eq(alice.address);
      expect(await balanceOf(alice)).to.eq(130n);
    });

    it("gives the pot to the first of two crackers to settle", async function () {
      await join(alice);
      await join(bob);
      const code = await peekCode(1);
      await submitGuess(alice, code);
      await submitGuess(bob, code);
      await (await game.connect(alice).claim()).wait();
      await (await game.connect(bob).claim()).wait();

      const bobFlag = await game.claimOf(1, bob.address);
      const bobProof = await fhevm.publicDecrypt([bobFlag]);
      const aliceFlag = await game.claimOf(1, alice.address);
      const aliceProof = await fhevm.publicDecrypt([aliceFlag]);

      await game.settle(bob.address, bobProof.abiEncodedClearValues, bobProof.decryptionProof);
      await expect(
        game.settle(alice.address, aliceProof.abiEncodedClearValues, aliceProof.decryptionProof),
      ).to.be.revertedWithCustomError(game, "NoPendingClaim");
      expect(await balanceOf(bob)).to.eq(135n);
      expect(await balanceOf(alice)).to.eq(95n);
    });
  });

  describe("full game", function () {
    it("can be solved from the encrypted clues alone", async function () {
      await join(alice);
      let candidates = allCodes();
      let guesses = 0;
      let clue = 0;
      while (clue !== CLUE_PERFECT) {
        const guess = candidates[0];
        await submitGuess(alice, guess);
        clue = await lastClue(alice);
        guesses += 1;
        candidates = candidates.filter((code) => expectedClue(guess, code) === clue);
        expect(candidates.length, "the clue must stay consistent with some code").to.be.greaterThan(0);
        expect(guesses).to.be.lessThan(12);
      }
      await expect(claimAndSettle(alice)).to.emit(game, "RoundSettled");
      expect(await balanceOf(alice)).to.eq(130n);
    });

    it("plays several rounds in a row", async function () {
      await join(alice);
      for (let round = 1; round <= 3; round++) {
        const code = await peekCode(round);
        await submitGuess(alice, code);
        await claimAndSettle(alice);
      }
      expect(await game.currentRound()).to.eq(4n);
      expect(await game.wins(alice.address)).to.eq(3n);
      expect(await balanceOf(alice)).to.eq(190n);
    });
  });
});
