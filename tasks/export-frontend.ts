import fs from "fs";
import path from "path";
import { task } from "hardhat/config";

/**
 * Writes the ABIs and, for the selected network, the deployed addresses that the frontend reads.
 *
 *   npx hardhat export-frontend --network sepolia
 */
task("export-frontend", "Exports ABIs and deployed addresses to frontend/src/contracts").setAction(
  async (_args, hre) => {
    const outDir = path.join(hre.config.paths.root, "frontend", "src", "contracts");
    fs.mkdirSync(outDir, { recursive: true });

    for (const name of ["Crackpot", "CrackpotChips"]) {
      const artifact = await hre.artifacts.readArtifact(name);
      const source = `export const ${name}Abi = ${JSON.stringify(artifact.abi, null, 2)} as const;\n`;
      fs.writeFileSync(path.join(outDir, `${name}Abi.ts`), source);
    }

    const file = path.join(outDir, "deployments.json");
    const deployments = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
    const game = await hre.deployments.getOrNull("Crackpot");
    if (game) {
      const chainId = String(hre.network.config.chainId);
      const chips: string = await hre.deployments.read("Crackpot", "chips");
      deployments[chainId] = {
        network: hre.network.name,
        crackpot: game.address,
        chips,
        deployBlock: game.receipt?.blockNumber ?? 0,
      };
      console.log(`Exported ${hre.network.name} (${chainId}): ${game.address}`);
    }
    fs.writeFileSync(file, JSON.stringify(deployments, null, 2) + "\n");
  },
);
