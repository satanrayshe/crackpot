import { BrowserProvider, type Contract, type Eip1193Provider } from "ethers";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CHAIN_ID,
  CHAIN_ID_HEX,
  ZERO_HANDLE,
  chipsContract,
  deployment,
  gameContract,
  readProvider,
  type Handle,
} from "./chain";
import {
  decryptPrivate,
  decryptPublic,
  encryptGuess,
  getSdk,
  grantPermit,
  hasPermit,
  isUserRejection,
  sleep,
  type PrivateItem,
} from "./fhe";
import { CLUE_PERFECT, CODE_LENGTH, expectedClue } from "./game";

export type Attempt = {
  index: number;
  guessHandles: Handle[];
  clueHandle: Handle;
  /** Present once decrypted by the owner. */
  guess?: number[];
  clue?: number;
};

export type RoundView = {
  id: number;
  openedAt: number;
  settledAt: number;
  winner: string | null;
  guessCount: number;
  winnerGuesses: number;
  codePublished: boolean;
  codeHandles: Handle[];
  /** Known once the round is settled and the code has been decrypted or published. */
  code?: number[];
  players: { address: string; guesses: number }[];
};

export type Me = {
  address: string;
  chainOk: boolean;
  operator: boolean;
  nextClaimAt: number;
  balanceHandle: Handle;
  balance?: bigint;
  unlocked: boolean;
  wins: number;
};

/** What the app is doing right now, shown as a step-by-step status line. */
export type Activity =
  | { kind: "idle" }
  | { kind: "connect" | "faucet" | "approve" | "unlock" | "publish"; step: string }
  | { kind: "guess"; step: "encrypt" | "send" | "confirm" | "decrypt"; guess: number[] }
  | { kind: "claim"; step: "request" | "decrypt" | "settle" };

export type Audit = { roundId: number; checked: number; ok: boolean };

type InjectedProvider = Eip1193Provider & {
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
};

function injected(): InjectedProvider | undefined {
  return (window as unknown as { ethereum?: InjectedProvider }).ethereum;
}

const HISTORY_SIZE = 6;
const OPERATOR_SECONDS = 180 * 24 * 60 * 60;

function describeError(error: unknown): string {
  if (isUserRejection(error)) return "Request rejected in the wallet.";
  const e = error as { revert?: { name?: string }; shortMessage?: string; message?: string };
  switch (e?.revert?.name) {
    case "FaucetCoolingDown":
      return "The faucet is cooling down. You can claim chips once every 24 hours.";
    case "NotCracked":
      return "The proof says this guess was not perfect, so there is nothing to claim.";
    case "NoPendingClaim":
    case "NothingToClaim":
      return "This round was settled by someone else first. A new round is open.";
    case "CodeAlreadyPublished":
      return "The code of this round is already published.";
  }
  if (/insufficient funds/i.test(e?.message ?? "")) return "This wallet needs a little Sepolia ETH for gas.";
  return e?.shortMessage ?? e?.message ?? "Something went wrong.";
}

export function useCrackpot() {
  const [me, setMe] = useState<Me | null>(null);
  const [round, setRound] = useState<RoundView | null>(null);
  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [history, setHistory] = useState<RoundView[]>([]);
  const [audits, setAudits] = useState<Record<number, Audit>>({});
  const [activity, setActivity] = useState<Activity>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  const clear = useRef(new Map<Handle, bigint>());
  const codes = useRef(new Map<number, number[]>());
  const account = useRef<string | null>(null);
  const lastRoundId = useRef<number | null>(null);
  const decrypting = useRef(false);
  const revealing = useRef(new Map<number, Promise<number[]>>());

  const ready = Boolean(deployment);

  // ------------------------------------------------------------------ reads

  const readRound = useCallback(async (id: number): Promise<RoundView> => {
    const game = gameContract();
    const [info, playerList] = await Promise.all([game.getRound(id), game.playersOf(id)]);
    const view: RoundView = {
      id,
      openedAt: Number(info.openedAt),
      settledAt: Number(info.settledAt),
      winner: info.settledAt === 0n ? null : (info.winner as string),
      guessCount: Number(info.guessCount),
      winnerGuesses: Number(info.winnerGuesses),
      codePublished: info.codePublished as boolean,
      codeHandles: [...info.code] as Handle[],
      players: (playerList[0] as string[]).map((address, i) => ({
        address,
        guesses: Number(playerList[1][i]),
      })),
    };
    if (view.codePublished) codes.current.set(id, [...info.clearCode].map(Number));
    view.code = codes.current.get(id);
    return view;
  }, []);

  const withClear = useCallback((list: Attempt[]): Attempt[] => {
    return list.map((attempt) => {
      const guess = attempt.guessHandles.map((handle) => clear.current.get(handle));
      const clue = clear.current.get(attempt.clueHandle);
      return {
        ...attempt,
        guess: guess.every((value) => value !== undefined) ? guess.map(Number) : undefined,
        clue: clue === undefined ? undefined : Number(clue),
      };
    });
  }, []);

  const readAttempts = useCallback(
    async (roundId: number, address: string): Promise<Attempt[]> => {
      const raw = (await gameContract().attemptsOf(roundId, address)) as { guess: Handle[]; clue: Handle }[];
      return withClear(
        raw.map((attempt, index) => ({
          index,
          guessHandles: [...attempt.guess] as Handle[],
          clueHandle: attempt.clue as Handle,
        })),
      );
    },
    [withClear],
  );

  const refresh = useCallback(async () => {
    if (!ready) return;
    const game = gameContract();
    const id = Number(await game.currentRound());
    const address = account.current;
    const [view, mine] = await Promise.all([readRound(id), address ? readAttempts(id, address) : Promise.resolve([])]);

    if (lastRoundId.current !== null && id > lastRoundId.current) {
      const previous = await readRound(id - 1);
      const mineWon = address && previous.winner?.toLowerCase() === address.toLowerCase();
      setNotice(
        mineWon
          ? `You cracked round ${id - 1}. The pot is yours and round ${id} is open.`
          : `Round ${id - 1} was cracked by another player. Round ${id} is open with a new code.`,
      );
    }
    lastRoundId.current = id;
    setRound(view);
    setAttempts(mine);

    const past: Promise<RoundView>[] = [];
    for (let past_id = id - 1; past_id >= Math.max(1, id - HISTORY_SIZE); past_id--) past.push(readRound(past_id));
    setHistory(await Promise.all(past));

    if (address) {
      const chips = chipsContract();
      const [operator, nextClaimAt, balanceHandle, wins] = await Promise.all([
        chips.isOperator(address, deployment!.crackpot),
        chips.nextClaimAt(address),
        chips.confidentialBalanceOf(address),
        game.wins(address),
      ]);
      const ethereum = injected();
      const unlocked = ethereum ? await hasPermit(getSdk(ethereum), [deployment!.crackpot, deployment!.chips]) : false;
      setMe((previous) =>
        previous && previous.address === address
          ? {
              ...previous,
              operator: Boolean(operator),
              nextClaimAt: Number(nextClaimAt),
              balanceHandle: balanceHandle as Handle,
              balance: clear.current.get(balanceHandle as Handle),
              unlocked,
              wins: Number(wins),
            }
          : previous,
      );
    }
    setNow(Math.floor(Date.now() / 1000));
    setLoaded(true);
  }, [ready, readRound, readAttempts]);

  /** Waits until the read RPC has caught up with a mined transaction, then refreshes. */
  const settleAndRefresh = useCallback(
    async (blockNumber: number) => {
      for (let i = 0; i < 20 && (await readProvider().getBlockNumber()) < blockNumber; i++) await sleep(1500);
      await refresh();
    },
    [refresh],
  );

  // ------------------------------------------------------------------ wallet

  const signerContracts = useCallback(async (): Promise<{ game: Contract; chips: Contract }> => {
    const ethereum = injected();
    if (!ethereum) throw new Error("No wallet found. Install MetaMask or another browser wallet.");
    const signer = await new BrowserProvider(ethereum).getSigner();
    return { game: gameContract(signer), chips: chipsContract(signer) };
  }, []);

  const adopt = useCallback(
    async (address: string | null, chainId: number) => {
      account.current = address;
      clear.current = new Map();
      setAttempts([]);
      setAudits({});
      setMe(
        address
          ? {
              address,
              chainOk: chainId === CHAIN_ID,
              operator: false,
              nextClaimAt: 0,
              balanceHandle: ZERO_HANDLE,
              unlocked: false,
              wins: 0,
            }
          : null,
      );
      await refresh().catch(() => undefined);
    },
    [refresh],
  );

  const connect = useCallback(async () => {
    const ethereum = injected();
    if (!ethereum) {
      setError("No wallet found. Install MetaMask or another browser wallet to play.");
      return;
    }
    setError(null);
    setActivity({ kind: "connect", step: "Waiting for the wallet" });
    try {
      const accounts = (await ethereum.request({ method: "eth_requestAccounts" })) as string[];
      let chainId = Number(await ethereum.request({ method: "eth_chainId" }));
      if (chainId !== CHAIN_ID) {
        await ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_ID_HEX }] });
        chainId = Number(await ethereum.request({ method: "eth_chainId" }));
      }
      await adopt(accounts[0] ?? null, chainId);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setActivity({ kind: "idle" });
    }
  }, [adopt]);

  useEffect(() => {
    const ethereum = injected();
    void refresh().catch((e) => setError(describeError(e)));
    if (!ethereum) return;

    // Restore a previously authorised connection without prompting.
    void (async () => {
      try {
        const accounts = (await ethereum.request({ method: "eth_accounts" })) as string[];
        if (accounts.length > 0) {
          const chainId = Number(await ethereum.request({ method: "eth_chainId" }));
          await adopt(accounts[0], chainId);
        }
      } catch {
        /* the wallet is locked: the user can connect manually */
      }
    })();

    const onAccounts = (accounts: unknown) => {
      void (async () => {
        const next = (accounts as string[])[0] ?? null;
        const chainId = Number(await ethereum.request({ method: "eth_chainId" }));
        await adopt(next, chainId);
      })();
    };
    const onChain = () => window.location.reload();
    ethereum.on?.("accountsChanged", onAccounts);
    ethereum.on?.("chainChanged", onChain);
    return () => {
      ethereum.removeListener?.("accountsChanged", onAccounts);
      ethereum.removeListener?.("chainChanged", onChain);
    };
  }, [adopt, refresh]);

  useEffect(() => {
    if (!ready) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh().catch(() => undefined);
    }, 12000);
    return () => window.clearInterval(timer);
  }, [ready, refresh]);

  // ------------------------------------------------------------------ private decryption

  /** Decrypts whatever the connected player can read and has not been decrypted yet. */
  const decryptPending = useCallback(
    async (list: Attempt[], balanceHandle: Handle | undefined, patient: boolean) => {
      const ethereum = injected();
      if (!ethereum || !deployment || decrypting.current) return;
      const items: PrivateItem[] = [];
      for (const attempt of list) {
        for (const handle of [...attempt.guessHandles, attempt.clueHandle]) {
          if (!clear.current.has(handle)) items.push({ handle, contractAddress: deployment.crackpot });
        }
      }
      if (balanceHandle && balanceHandle !== ZERO_HANDLE && !clear.current.has(balanceHandle)) {
        items.push({ handle: balanceHandle, contractAddress: deployment.chips });
      }
      if (items.length === 0) return;
      decrypting.current = true;
      try {
        const values = await decryptPrivate(getSdk(ethereum), items, patient ? {} : { attempts: 3 });
        for (const [handle, value] of values) clear.current.set(handle, value);
        setAttempts((current) => withClear(current));
        setMe((current) =>
          current ? { ...current, balance: clear.current.get(current.balanceHandle) ?? current.balance } : current,
        );
      } finally {
        decrypting.current = false;
      }
    },
    [withClear],
  );

  useEffect(() => {
    if (!me?.unlocked || activity.kind === "guess") return;
    // Async fetch from the relayer; state is updated when it resolves.
    // oxlint-disable-next-line react/set-state-in-effect
    void decryptPending(attempts, me.balanceHandle, false).catch(() => undefined);
  }, [me?.unlocked, me?.balanceHandle, attempts, activity.kind, decryptPending]);

  // ------------------------------------------------------------------ actions

  const run = useCallback(async (work: () => Promise<void>) => {
    setError(null);
    try {
      await work();
    } catch (e) {
      console.error(e);
      setError(describeError(e));
    } finally {
      setActivity({ kind: "idle" });
    }
  }, []);

  const claimChips = useCallback(
    () =>
      run(async () => {
        setActivity({ kind: "faucet", step: "Confirm the faucet claim in your wallet" });
        const { chips } = await signerContracts();
        const tx = await chips.claim();
        setActivity({ kind: "faucet", step: "Minting 100 encrypted chips" });
        const receipt = await tx.wait();
        await settleAndRefresh(receipt.blockNumber);
      }),
    [run, signerContracts, settleAndRefresh],
  );

  const approve = useCallback(
    () =>
      run(async () => {
        setActivity({ kind: "approve", step: "Confirm the approval in your wallet" });
        const { chips } = await signerContracts();
        const until = Math.floor(Date.now() / 1000) + OPERATOR_SECONDS;
        const tx = await chips.setOperator(deployment!.crackpot, until);
        setActivity({ kind: "approve", step: "Letting the game collect your antes" });
        const receipt = await tx.wait();
        await settleAndRefresh(receipt.blockNumber);
      }),
    [run, signerContracts, settleAndRefresh],
  );

  const unlock = useCallback(
    () =>
      run(async () => {
        const ethereum = injected();
        if (!ethereum) return;
        setActivity({ kind: "unlock", step: "Sign the decryption permit in your wallet" });
        await grantPermit(getSdk(ethereum), [deployment!.crackpot, deployment!.chips]);
        setMe((current) => (current ? { ...current, unlocked: true } : current));
      }),
    [run],
  );

  const submitGuess = useCallback(
    (guess: number[]) =>
      run(async () => {
        const ethereum = injected();
        if (!ethereum || !me || !deployment) return;
        const sdk = getSdk(ethereum);

        setActivity({ kind: "guess", step: "encrypt", guess });
        const { game } = await signerContracts();
        const encrypted = await encryptGuess(sdk, guess, deployment.crackpot, me.address);

        setActivity({ kind: "guess", step: "send", guess });
        const args = [...encrypted.handles, encrypted.inputProof] as const;
        const gas = await game.guess.estimateGas(...args);
        const tx = await game.guess(...args, { gasLimit: (gas * 13n) / 10n });

        setActivity({ kind: "guess", step: "confirm", guess });
        const receipt = await tx.wait();
        for (let i = 0; i < 20 && (await readProvider().getBlockNumber()) < receipt.blockNumber; i++) await sleep(1500);

        setActivity({ kind: "guess", step: "decrypt", guess });
        let roundId = round?.id ?? 0;
        for (const log of receipt.logs) {
          const parsed = game.interface.parseLog(log);
          if (parsed?.name === "GuessSubmitted") roundId = Number(parsed.args.roundId);
        }
        const list = await readAttempts(roundId, me.address);
        setAttempts(list);
        if (!(await hasPermit(sdk, [deployment.crackpot, deployment.chips]))) {
          await grantPermit(sdk, [deployment.crackpot, deployment.chips]);
        }
        const balanceHandle = (await chipsContract().confidentialBalanceOf(me.address)) as Handle;
        setMe((current) => (current ? { ...current, unlocked: true, balanceHandle } : current));
        await decryptPending(list, balanceHandle, true);
        await refresh();
      }),
    [run, me, round, signerContracts, readAttempts, decryptPending, refresh],
  );

  const claimPot = useCallback(
    () =>
      run(async () => {
        const ethereum = injected();
        if (!ethereum || !me || !round) return;
        const sdk = getSdk(ethereum);
        const { game } = await signerContracts();

        let flag = (await gameContract().claimOf(round.id, me.address)) as Handle;
        if (flag === ZERO_HANDLE) {
          setActivity({ kind: "claim", step: "request" });
          const tx = await game.claim();
          const receipt = await tx.wait();
          for (let i = 0; i < 20 && (await readProvider().getBlockNumber()) < receipt.blockNumber; i++) {
            await sleep(1500);
          }
          flag = (await gameContract().claimOf(round.id, me.address)) as Handle;
        }

        setActivity({ kind: "claim", step: "decrypt" });
        const proof = await decryptPublic(sdk, [flag]);

        setActivity({ kind: "claim", step: "settle" });
        const gas = await game.settle.estimateGas(me.address, proof.abiEncodedClearValues, proof.decryptionProof);
        const tx = await game.settle(me.address, proof.abiEncodedClearValues, proof.decryptionProof, {
          gasLimit: (gas * 13n) / 10n,
        });
        const receipt = await tx.wait();
        await settleAndRefresh(receipt.blockNumber);
      }),
    [run, me, round, signerContracts, settleAndRefresh],
  );

  /** Decrypts the revealed code of a settled round through the relayer (no transaction). */
  const revealCode = useCallback(async (target: RoundView): Promise<number[] | undefined> => {
    const known = codes.current.get(target.id);
    if (known) return known;
    const ethereum = injected();
    if (!ethereum || target.settledAt === 0) return undefined;
    // One relayer request per round, shared by every caller.
    let pending = revealing.current.get(target.id);
    if (!pending) {
      pending = decryptPublic(getSdk(ethereum), target.codeHandles, { attempts: 6 })
        .then((result) => result.values.map(Number))
        .finally(() => revealing.current.delete(target.id));
      revealing.current.set(target.id, pending);
    }
    const code = await pending;
    codes.current.set(target.id, code);
    setHistory((current) => current.map((item) => (item.id === target.id ? { ...item, code } : item)));
    return code;
  }, []);

  useEffect(() => {
    if (!me) return;
    for (const past of history) {
      // oxlint-disable-next-line react/set-state-in-effect -- async relayer call
      if (past.settledAt !== 0 && !past.code) void revealCode(past).catch(() => undefined);
    }
  }, [me, history, revealCode]);

  const publishCode = useCallback(
    (target: RoundView) =>
      run(async () => {
        const ethereum = injected();
        if (!ethereum) return;
        setActivity({ kind: "publish", step: "Fetching the signed decryption of the code" });
        const proof = await decryptPublic(getSdk(ethereum), target.codeHandles);
        const { game } = await signerContracts();
        setActivity({ kind: "publish", step: "Verifying the code on-chain" });
        const tx = await game.publishCode(target.id, proof.abiEncodedClearValues, proof.decryptionProof);
        const receipt = await tx.wait();
        await settleAndRefresh(receipt.blockNumber);
      }),
    [run, signerContracts, settleAndRefresh],
  );

  /** Re-checks every clue the player received in a settled round against the revealed code. */
  const audit = useCallback(
    (target: RoundView) =>
      run(async () => {
        const ethereum = injected();
        if (!ethereum || !me || !deployment) return;
        setActivity({ kind: "unlock", step: `Auditing your clues of round ${target.id}` });
        const code = await revealCode(target);
        if (!code) throw new Error("The code of this round is not decryptable yet.");
        const list = await readAttempts(target.id, me.address);
        const items: PrivateItem[] = list.flatMap((attempt) =>
          [...attempt.guessHandles, attempt.clueHandle].map((handle) => ({
            handle,
            contractAddress: deployment!.crackpot,
          })),
        );
        const values = items.length ? await decryptPrivate(getSdk(ethereum), items, { attempts: 3 }) : new Map();
        const ok = list.every((attempt) => {
          const guess = attempt.guessHandles.map((handle) => Number(values.get(handle)));
          return Number(values.get(attempt.clueHandle)) === expectedClue(guess, code);
        });
        setAudits((current) => ({ ...current, [target.id]: { roundId: target.id, checked: list.length, ok } }));
      }),
    [run, me, revealCode, readAttempts],
  );

  const cracked = useMemo(() => attempts.some((attempt) => attempt.clue === CLUE_PERFECT), [attempts]);

  return {
    ready,
    loaded,
    now,
    hasWallet: Boolean(injected()),
    me,
    round,
    attempts,
    history,
    audits,
    activity,
    error,
    notice,
    cracked,
    codeLength: CODE_LENGTH,
    dismissError: () => setError(null),
    dismissNotice: () => setNotice(null),
    connect,
    claimChips,
    approve,
    unlock,
    submitGuess,
    claimPot,
    publishCode,
    audit,
  };
}

export type Crackpot = ReturnType<typeof useCrackpot>;
