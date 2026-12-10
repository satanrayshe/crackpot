import { task } from "hardhat/config";

/**
 * Prints the public state of the game: current round, guesses, players and recent winners.
 *
 *   npx hardhat crackpot:status --network sepolia
 */
task("crackpot:status", "Prints the public state of the deployed game").setAction(async (_args, hre) => {
  const deployment = await hre.deployments.get("Crackpot");
  const game = await hre.ethers.getContractAt("Crackpot", deployment.address);
  const current = await game.currentRound();

  console.log(`Crackpot ${deployment.address} on ${hre.network.name}`);
  console.log(`CHIP     ${await game.chips()}`);

  for (let id = current; id >= 1n && id > current - 5n; id--) {
    const round = await game.getRound(id);
    const [players, counts] = await game.playersOf(id);
    if (round.settledAt === 0n) {
      console.log(`Round ${id}: open, ${round.guessCount} guesses, ${players.length} players`);
    } else {
      const code = round.codePublished ? `[${round.clearCode.join(", ")}]` : "revealed, not published on-chain";
      console.log(`Round ${id}: won by ${round.winner} in ${round.winnerGuesses} guesses, code ${code}`);
    }
    players.forEach((player, i) => console.log(`  ${player}: ${counts[i]} guesses`));
  }
});
