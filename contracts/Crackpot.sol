// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {CrackpotChips} from "./CrackpotChips.sol";

/// @title Crackpot
/// @notice A code-breaking race for a confidential pot.
///
/// Each round the contract draws a secret 4-symbol code (8 possible symbols per slot) with the
/// FHEVM on-chain random generator. The code only ever exists as ciphertext: no player, operator
/// or validator can read it while the round is open.
///
/// Players submit encrypted guesses. Each guess costs a fixed ante in CHIP, an ERC-7984
/// confidential token, which goes into the pot. The contract compares the guess with the code
/// homomorphically and stores an encrypted clue that only the guesser can decrypt, so nobody can
/// copy another player's progress. The first player to prove a perfect guess takes the pot, the
/// code is revealed for everyone to audit, and a new round opens.
///
/// @dev Clue encoding: 2 bits per slot, slot `i` at bits `2i..2i+1`.
///      0 = symbol not in the code, 1 = symbol in the code but not in this slot,
///      2 = right symbol in the right slot. `CLUE_UNPAID` (0xFF) means the ante
///      could not be paid, so the guess was not evaluated.
contract Crackpot is ZamaEthereumConfig {
    /// @notice Number of slots in a code.
    uint8 public constant CODE_LENGTH = 4;
    /// @notice Number of distinct symbols per slot. Must be a power of two (FHE random bound).
    uint8 public constant SYMBOLS = 8;
    /// @notice Chips paid into the pot for each guess.
    uint64 public constant ANTE = 5;
    /// @notice Chips minted by the house into each new pot.
    uint64 public constant SEED = 30;
    /// @notice Clue value stored when the ante transfer failed.
    uint8 public constant CLUE_UNPAID = 0xFF;

    /// @notice Public metadata of a round. Everything secret lives in ciphertext handles.
    struct RoundInfo {
        uint64 openedAt;
        uint64 settledAt;
        address winner;
        uint32 guessCount;
        uint32 winnerGuesses;
        bool codePublished;
        uint8[4] clearCode;
        euint8[4] code;
    }

    /// @notice One guess of one player: the encrypted guess and its encrypted clue.
    struct Attempt {
        euint8[4] guess;
        euint8 clue;
    }

    struct Round {
        euint8[4] code;
        euint64 pot;
        uint64 openedAt;
        uint64 settledAt;
        address winner;
        uint32 guessCount;
        uint32 winnerGuesses;
        bool codePublished;
        uint8[4] clearCode;
        address[] players;
    }

    /// @notice The CHIP token, deployed by this contract.
    CrackpotChips public chips;
    /// @notice Id of the round currently open. Rounds start at 1.
    uint256 public currentRound;
    /// @notice Number of rounds won by each address.
    mapping(address player => uint32 count) public wins;

    mapping(uint256 roundId => Round round) private _rounds;
    mapping(uint256 roundId => mapping(address player => Attempt[] attempts)) private _attempts;
    mapping(uint256 roundId => mapping(address player => ebool flag)) private _cracked;
    mapping(uint256 roundId => mapping(address player => ebool flag)) private _claims;

    euint64 private _ante;

    /// @notice A new round opened with a fresh encrypted code.
    event RoundOpened(uint256 indexed roundId);
    /// @notice `player` submitted their `attemptIndex`-th guess (0-based) in `roundId`.
    event GuessSubmitted(uint256 indexed roundId, address indexed player, uint256 attemptIndex);
    /// @notice `player` asked for their "cracked" flag to be publicly decrypted.
    event CrackClaimed(uint256 indexed roundId, address indexed player, ebool flag);
    /// @notice `winner` proved a perfect guess and received the pot.
    event RoundSettled(uint256 indexed roundId, address indexed winner, uint32 winnerGuesses, uint32 totalGuesses);
    /// @notice The decrypted code of a settled round was verified and stored on-chain.
    event CodePublished(uint256 indexed roundId, uint8[4] code);

    /// @notice The player has not guessed in the current round.
    error NothingToClaim();
    /// @notice The player has no pending claim in the current round.
    error NoPendingClaim();
    /// @notice The decrypted flag is false: the player did not crack the code.
    error NotCracked();
    /// @notice The round is not settled yet.
    error RoundNotSettled();
    /// @notice The code of this round is already published.
    error CodeAlreadyPublished();

    constructor() {
        chips = new CrackpotChips(address(this));
        _ante = FHE.asEuint64(ANTE);
        FHE.allowThis(_ante);
        _openRound();
    }

    // ---------------------------------------------------------------------------------------
    // Play
    // ---------------------------------------------------------------------------------------

    /// @notice Submits an encrypted guess for the current round and pays the ante.
    /// @dev The caller must have set this contract as operator on the CHIP token. If the ante
    /// cannot be paid the transfer moves 0 chips and the clue is set to `CLUE_UNPAID`, without
    /// revealing anything about the code or about the caller's balance to third parties.
    /// @param g0 Encrypted symbol of slot 0 (and so on for g1..g3), each in `[0, SYMBOLS)`.
    /// @param inputProof Zero-knowledge proof for the four encrypted inputs.
    function guess(
        externalEuint8 g0,
        externalEuint8 g1,
        externalEuint8 g2,
        externalEuint8 g3,
        bytes calldata inputProof
    ) external {
        uint256 roundId = currentRound;
        Round storage round = _rounds[roundId];

        euint8[4] memory picks;
        picks[0] = FHE.fromExternal(g0, inputProof);
        picks[1] = FHE.fromExternal(g1, inputProof);
        picks[2] = FHE.fromExternal(g2, inputProof);
        picks[3] = FHE.fromExternal(g3, inputProof);

        // Ante: a confidential transfer that silently moves 0 if the balance is too low.
        FHE.allowTransient(_ante, address(chips));
        euint64 paid = chips.confidentialTransferFrom(msg.sender, address(this), _ante);
        ebool funded = FHE.eq(paid, ANTE);
        round.pot = FHE.add(round.pot, paid);
        FHE.allowThis(round.pot);

        (euint8 clue, ebool perfect) = _compare(picks, round.code);
        clue = FHE.select(funded, clue, FHE.asEuint8(CLUE_UNPAID));
        ebool cracked = FHE.and(perfect, funded);

        ebool previous = _cracked[roundId][msg.sender];
        if (FHE.isInitialized(previous)) {
            cracked = FHE.or(previous, cracked);
        } else {
            round.players.push(msg.sender);
        }
        FHE.allowThis(cracked);
        _cracked[roundId][msg.sender] = cracked;

        Attempt storage attempt = _attempts[roundId][msg.sender].push();
        for (uint256 i = 0; i < CODE_LENGTH; ++i) {
            FHE.allowThis(picks[i]);
            FHE.allow(picks[i], msg.sender);
            attempt.guess[i] = picks[i];
        }
        FHE.allowThis(clue);
        FHE.allow(clue, msg.sender);
        attempt.clue = clue;

        ++round.guessCount;
        emit GuessSubmitted(roundId, msg.sender, _attempts[roundId][msg.sender].length - 1);
    }

    /// @notice Step 1 of winning: marks the caller's encrypted "cracked" flag as publicly
    /// decryptable so its value can be proven on-chain in `settle`.
    /// @dev Calling this without a perfect guess only reveals that the caller has not won.
    function claim() external returns (ebool flag) {
        uint256 roundId = currentRound;
        flag = _cracked[roundId][msg.sender];
        require(FHE.isInitialized(flag), NothingToClaim());
        FHE.makePubliclyDecryptable(flag);
        _claims[roundId][msg.sender] = flag;
        emit CrackClaimed(roundId, msg.sender, flag);
    }

    /// @notice Step 2 of winning: verifies the KMS-signed decryption of `player`'s claimed flag,
    /// pays them the pot, reveals the code and opens the next round. Anyone can relay this call.
    /// @param player The claimant.
    /// @param abiEncodedCleartexts ABI encoding of the decrypted flag, as returned by the relayer.
    /// @param decryptionProof KMS signatures for the decryption.
    function settle(address player, bytes calldata abiEncodedCleartexts, bytes calldata decryptionProof) external {
        uint256 roundId = currentRound;
        Round storage round = _rounds[roundId];
        ebool flag = _claims[roundId][player];
        require(FHE.isInitialized(flag), NoPendingClaim());

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(flag);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
        require(abi.decode(abiEncodedCleartexts, (bool)), NotCracked());

        round.winner = player;
        round.settledAt = uint64(block.timestamp);
        round.winnerGuesses = uint32(_attempts[roundId][player].length);
        ++wins[player];

        // Pay the whole pot, still encrypted, to the winner.
        FHE.allowTransient(round.pot, address(chips));
        chips.confidentialTransfer(player, round.pot);

        // Reveal the code so every clue of the round can be audited.
        for (uint256 i = 0; i < CODE_LENGTH; ++i) {
            FHE.makePubliclyDecryptable(round.code[i]);
        }

        emit RoundSettled(roundId, player, round.winnerGuesses, round.guessCount);
        _openRound();
    }

    /// @notice Stores the decrypted code of a settled round on-chain after verifying the KMS
    /// signatures. Optional: the code is publicly decryptable as soon as the round settles.
    function publishCode(
        uint256 roundId,
        bytes calldata abiEncodedCleartexts,
        bytes calldata decryptionProof
    ) external {
        Round storage round = _rounds[roundId];
        require(round.settledAt != 0, RoundNotSettled());
        require(!round.codePublished, CodeAlreadyPublished());

        bytes32[] memory handles = new bytes32[](CODE_LENGTH);
        for (uint256 i = 0; i < CODE_LENGTH; ++i) {
            handles[i] = FHE.toBytes32(round.code[i]);
        }
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);

        (uint8 c0, uint8 c1, uint8 c2, uint8 c3) = abi.decode(abiEncodedCleartexts, (uint8, uint8, uint8, uint8));
        round.clearCode = [c0, c1, c2, c3];
        round.codePublished = true;
        emit CodePublished(roundId, round.clearCode);
    }

    // ---------------------------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------------------------

    /// @notice Public metadata of a round, plus the handles of its encrypted code.
    /// @dev The code handles are only decryptable (by anyone) once the round is settled.
    function getRound(uint256 roundId) external view returns (RoundInfo memory info) {
        Round storage round = _rounds[roundId];
        info.openedAt = round.openedAt;
        info.settledAt = round.settledAt;
        info.winner = round.winner;
        info.guessCount = round.guessCount;
        info.winnerGuesses = round.winnerGuesses;
        info.codePublished = round.codePublished;
        info.clearCode = round.clearCode;
        info.code = round.code;
    }

    /// @notice Encrypted pot of a round. Only the game contract can use this handle.
    function potOf(uint256 roundId) external view returns (euint64) {
        return _rounds[roundId].pot;
    }

    /// @notice Players of a round and how many guesses each has made. Guess counts are public;
    /// guesses and clues are not.
    function playersOf(uint256 roundId) external view returns (address[] memory players, uint256[] memory guessCounts) {
        players = _rounds[roundId].players;
        guessCounts = new uint256[](players.length);
        for (uint256 i = 0; i < players.length; ++i) {
            guessCounts[i] = _attempts[roundId][players[i]].length;
        }
    }

    /// @notice All attempts of `player` in a round. Only `player` can decrypt them.
    function attemptsOf(uint256 roundId, address player) external view returns (Attempt[] memory) {
        return _attempts[roundId][player];
    }

    /// @notice The flag `player` asked to reveal with `claim` in a round (zero if none).
    function claimOf(uint256 roundId, address player) external view returns (ebool) {
        return _claims[roundId][player];
    }

    // ---------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------

    /// @dev Draws a fresh encrypted code and seeds the pot.
    function _openRound() private {
        uint256 roundId = ++currentRound;
        Round storage round = _rounds[roundId];
        for (uint256 i = 0; i < CODE_LENGTH; ++i) {
            euint8 symbol = FHE.randEuint8(SYMBOLS);
            FHE.allowThis(symbol);
            round.code[i] = symbol;
        }
        round.pot = chips.mintSeed(SEED);
        round.openedAt = uint64(block.timestamp);
        emit RoundOpened(roundId);
    }

    /// @dev Homomorphically compares a guess with the code.
    /// @return clue Packed per-slot clue, see the contract-level documentation.
    /// @return perfect Encrypted true when every slot is exact.
    function _compare(euint8[4] memory picks, euint8[4] storage code) private returns (euint8 clue, ebool perfect) {
        for (uint256 i = 0; i < CODE_LENGTH; ++i) {
            ebool exact = FHE.eq(picks[i], code[i]);
            ebool present = exact;
            for (uint256 j = 0; j < CODE_LENGTH; ++j) {
                if (j != i) present = FHE.or(present, FHE.eq(picks[i], code[j]));
            }
            // 0 = absent, 1 = present, 2 = exact (exact implies present).
            euint8 slot = FHE.add(FHE.asEuint8(exact), FHE.asEuint8(present));
            if (i == 0) {
                clue = slot;
                perfect = exact;
            } else {
                clue = FHE.or(clue, FHE.shl(slot, uint8(2 * i)));
                perfect = FHE.and(perfect, exact);
            }
        }
    }
}
