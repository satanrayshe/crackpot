import { Contract, JsonRpcProvider, type ContractRunner } from "ethers";
import { CrackpotAbi } from "../contracts/CrackpotAbi";
import { CrackpotChipsAbi } from "../contracts/CrackpotChipsAbi";
import deployments from "../contracts/deployments.json";

export const CHAIN_ID = 11155111;
export const CHAIN_ID_HEX = "0xaa36a7";
export const CHAIN_NAME = "Sepolia";
export const EXPLORER = "https://sepolia.etherscan.io";
export const READ_RPC: string = import.meta.env.VITE_SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com";
export const REPO_URL = "https://github.com/satanrayshe/crackpot";

type Deployment = { network: string; crackpot: string; chips: string; deployBlock: number };

/** Addresses of the Sepolia deployment, or undefined before the first deployment is exported. */
export const deployment = (deployments as Record<string, Deployment>)[String(CHAIN_ID)] as Deployment | undefined;

export type Handle = `0x${string}`;
export const ZERO_HANDLE = `0x${"0".repeat(64)}` as Handle;

let reader: JsonRpcProvider | undefined;

/** Shared read-only provider, so the page works before a wallet is connected. */
export function readProvider(): JsonRpcProvider {
  reader ??= new JsonRpcProvider(READ_RPC, CHAIN_ID, { staticNetwork: true, batchMaxCount: 10 });
  return reader;
}

export function gameContract(runner: ContractRunner = readProvider()): Contract {
  if (!deployment) throw new Error("Crackpot is not deployed on this network yet");
  return new Contract(deployment.crackpot, CrackpotAbi, runner);
}

export function chipsContract(runner: ContractRunner = readProvider()): Contract {
  if (!deployment) throw new Error("Crackpot is not deployed on this network yet");
  return new Contract(deployment.chips, CrackpotChipsAbi, runner);
}
