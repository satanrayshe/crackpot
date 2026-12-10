import type { Eip1193Provider } from "ethers";
import { ZamaSDK } from "@zama-fhe/sdk";
import { sepolia, type FheChain } from "@zama-fhe/sdk/chains";
import { createConfig } from "@zama-fhe/sdk/ethers";
import { web } from "@zama-fhe/sdk/web";
import { READ_RPC, type Handle } from "./chain";

/**
 * Thin wrapper around the Zama SDK: everything the game needs from FHE on the client.
 *
 *  - `encryptGuess`: encrypts the four symbols locally and builds the input proof.
 *  - `decryptPrivate`: user decryption. Only values this wallet was granted on-chain.
 *  - `decryptPublic`: values the contract made publicly decryptable, with the KMS proof
 *    that lets a contract verify them.
 */

const chain = { ...sepolia, network: READ_RPC } as const satisfies FheChain;

let current: { ethereum: Eip1193Provider; sdk: ZamaSDK } | undefined;

export function getSdk(ethereum: Eip1193Provider): ZamaSDK {
  if (current?.ethereum !== ethereum) {
    current?.sdk.terminate();
    const config = createConfig({
      chains: [chain],
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- EIP-1193 shapes differ only in typing
      ethereum: ethereum as any,
      relayers: { [chain.id]: web() },
    });
    current = { ethereum, sdk: new ZamaSDK(config) };
  }
  return current.sdk;
}

export async function encryptGuess(
  sdk: ZamaSDK,
  symbols: number[],
  contractAddress: string,
  userAddress: string,
): Promise<{ handles: Handle[]; inputProof: Handle }> {
  const { encryptedValues, inputProof } = await sdk.encrypt({
    values: symbols.map((symbol) => ({ value: BigInt(symbol), type: "euint8" as const })),
    contractAddress: contractAddress as Handle,
    userAddress: userAddress as Handle,
  });
  return { handles: encryptedValues as Handle[], inputProof: inputProof as Handle };
}

export async function hasPermit(sdk: ZamaSDK, contracts: string[]): Promise<boolean> {
  try {
    return await sdk.permits.hasPermit(contracts as Handle[]);
  } catch {
    return false;
  }
}

/** Asks the wallet for one EIP-712 signature that lets this browser decrypt the user's values. */
export async function grantPermit(sdk: ZamaSDK, contracts: string[]): Promise<void> {
  await sdk.permits.grantPermit(contracts as Handle[]);
}

export type PrivateItem = { handle: Handle; contractAddress: string };

/**
 * Decrypts values the connected wallet is allowed to read. Freshly computed ciphertexts take a
 * few seconds to reach the KMS, so the call is retried for a while before giving up.
 */
export async function decryptPrivate(
  sdk: ZamaSDK,
  items: PrivateItem[],
  { attempts = 12, delayMs = 5000 }: { attempts?: number; delayMs?: number } = {},
): Promise<Map<Handle, bigint>> {
  const input = items.map((item) => ({
    encryptedValue: item.handle,
    contractAddress: item.contractAddress as Handle,
  }));
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const values = await sdk.decryption.decryptValues(input);
      const result = new Map<Handle, bigint>();
      for (const item of items) {
        const value = values[item.handle];
        if (value === undefined) throw new Error("The relayer returned no value for a handle");
        result.set(item.handle, typeof value === "boolean" ? (value ? 1n : 0n) : BigInt(value));
      }
      return result;
    } catch (error) {
      lastError = error;
      if (isUserRejection(error)) throw error;
      await sleep(delayMs);
    }
  }
  throw lastError;
}

export type PublicDecryption = {
  values: (bigint | boolean | string)[];
  abiEncodedClearValues: Handle;
  decryptionProof: Handle;
};

/** Public decryption with the proof needed for on-chain verification. Retries like above. */
export async function decryptPublic(
  sdk: ZamaSDK,
  handles: Handle[],
  { attempts = 24, delayMs = 5000 }: { attempts?: number; delayMs?: number } = {},
): Promise<PublicDecryption> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const result = await sdk.decryption.decryptPublicValues(handles);
      return {
        values: handles.map((handle) => result.clearValues[handle] as bigint | boolean | string),
        abiEncodedClearValues: result.abiEncodedClearValues as Handle,
        decryptionProof: result.decryptionProof as Handle,
      };
    } catch (error) {
      lastError = error;
      await sleep(delayMs);
    }
  }
  throw lastError;
}

export function isUserRejection(error: unknown): boolean {
  const e = error as { code?: unknown; message?: string; cause?: unknown } | undefined;
  if (!e) return false;
  if (e.code === 4001 || e.code === "ACTION_REJECTED") return true;
  if (/user (rejected|denied)|rejected the request/i.test(e.message ?? "")) return true;
  return e.cause ? isUserRejection(e.cause) : false;
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
