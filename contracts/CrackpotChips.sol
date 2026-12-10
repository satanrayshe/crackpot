// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";

/// @title Crackpot Chips (CHIP)
/// @notice ERC-7984 confidential play-money token used for antes and pots in Crackpot.
/// @dev Balances and transfer amounts are encrypted. Chips have no monetary value: anyone can
/// claim a fixed stack from the faucet once per cooldown, and the game mints the seed of each pot.
contract CrackpotChips is ZamaEthereumConfig, ERC7984 {
    /// @notice Chips handed out per faucet claim.
    uint64 public constant FAUCET_AMOUNT = 100;
    /// @notice Minimum delay between two faucet claims by the same address.
    uint48 public constant FAUCET_COOLDOWN = 1 days;

    /// @notice The Crackpot game contract, the only address allowed to mint pot seeds.
    address public immutable game;

    /// @notice Timestamp of the last faucet claim of each address (0 if never claimed).
    mapping(address account => uint48 timestamp) public lastClaimAt;

    /// @notice Emitted when `account` claims chips from the faucet.
    event ChipsClaimed(address indexed account, uint64 amount);

    /// @notice The faucet was claimed too recently; it reopens at `availableAt`.
    error FaucetCoolingDown(uint48 availableAt);
    /// @notice The caller is not the game contract.
    error OnlyGame();

    constructor(address game_) ERC7984("Crackpot Chips", "CHIP", "") {
        game = game_;
    }

    /// @notice Chips are whole units.
    function decimals() public pure override returns (uint8) {
        return 0;
    }

    /// @notice Timestamp from which `account` can claim again.
    function nextClaimAt(address account) public view returns (uint48) {
        uint48 last = lastClaimAt[account];
        return last == 0 ? 0 : last + FAUCET_COOLDOWN;
    }

    /// @notice Mints `FAUCET_AMOUNT` chips to the caller, at most once per `FAUCET_COOLDOWN`.
    function claim() external {
        uint48 availableAt = nextClaimAt(msg.sender);
        require(block.timestamp >= availableAt, FaucetCoolingDown(availableAt));
        lastClaimAt[msg.sender] = uint48(block.timestamp);
        _mint(msg.sender, FHE.asEuint64(FAUCET_AMOUNT));
        emit ChipsClaimed(msg.sender, FAUCET_AMOUNT);
    }

    /// @notice Mints the seed of a new pot to the game contract.
    /// @return minted Encrypted amount minted; the game holds ACL access to it.
    function mintSeed(uint64 amount) external returns (euint64 minted) {
        require(msg.sender == game, OnlyGame());
        minted = _mint(game, FHE.asEuint64(amount));
    }
}
