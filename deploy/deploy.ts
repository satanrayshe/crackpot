import { DeployFunction } from "hardhat-deploy/types";
import { HardhatRuntimeEnvironment } from "hardhat/types";

const func: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const { deployer } = await hre.getNamedAccounts();
  const { deploy, read } = hre.deployments;

  const game = await deploy("Crackpot", { from: deployer, log: true });
  const chips: string = await read("Crackpot", "chips");

  console.log(`Crackpot:      ${game.address}`);
  console.log(`CrackpotChips: ${chips}`);
};
export default func;
func.id = "deploy_crackpot"; // id required to prevent reexecution
func.tags = ["Crackpot"];
