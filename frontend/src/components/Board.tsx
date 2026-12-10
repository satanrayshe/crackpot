import { useCallback, useEffect, useMemo, useState } from "react";
import { deployment } from "../lib/chain";
import {
  ANTE,
  CLUE_UNPAID,
  CODE_LENGTH,
  SYMBOLS,
  remainingCodes,
  shortHandle,
  unpackClue,
  type SlotClue,
} from "../lib/game";
import type { Attempt, Crackpot } from "../lib/useCrackpot";
import { Glyph, LockIcon } from "./Glyph";

const CLUE_LABEL: Record<SlotClue, string> = {
  exact: "Right symbol, right slot",
  present: "In the code, wrong slot",
  absent: "Not in the code",
};

const GUESS_STEPS = [
  { key: "encrypt", label: "Encrypting your guess in this browser" },
  { key: "send", label: "Confirm the transaction in your wallet" },
  { key: "confirm", label: "The contract is comparing ciphertexts" },
  { key: "decrypt", label: "Decrypting your private clue" },
] as const;

const CLAIM_STEPS = [
  { key: "request", label: "Asking the contract to reveal your win flag" },
  { key: "decrypt", label: "Fetching the signed decryption" },
  { key: "settle", label: "Proving the win on-chain and collecting the pot" },
] as const;

function Steps({ steps, active }: { steps: readonly { key: string; label: string }[]; active: string }) {
  const position = steps.findIndex((step) => step.key === active);
  return (
    <ol className="steps" aria-live="polite">
      {steps.map((step, i) => (
        <li key={step.key} className={i < position ? "done" : i === position ? "active" : ""}>
          <span className="step-dot" />
          {step.label}
        </li>
      ))}
    </ol>
  );
}

function AttemptRow({ attempt, locked }: { attempt: Attempt; locked: boolean }) {
  const unpaid = attempt.clue === CLUE_UNPAID;
  const clues = attempt.clue !== undefined && !unpaid ? unpackClue(attempt.clue) : undefined;
  return (
    <li className="attempt">
      <span className="attempt-index">{String(attempt.index + 1).padStart(2, "0")}</span>
      <div className="slots">
        {attempt.guessHandles.map((handle, i) =>
          attempt.guess ? (
            <div
              key={handle}
              className={`tile ${clues ? clues[i] : "pending"}`}
              title={clues ? CLUE_LABEL[clues[i]] : ""}
            >
              <Glyph symbol={attempt.guess[i]} />
            </div>
          ) : (
            <div key={handle} className="tile sealed" title={`Ciphertext handle ${handle}`}>
              <LockIcon />
              <span className="cipher">{shortHandle(handle)}</span>
            </div>
          ),
        )}
      </div>
      <span className="attempt-note">
        {unpaid
          ? "Ante not paid: no clue"
          : clues
            ? clues.every((clue) => clue === "exact")
              ? "Cracked"
              : `${clues.filter((clue) => clue === "exact").length} exact, ${clues.filter((clue) => clue === "present").length} misplaced`
            : locked
              ? "Encrypted for you"
              : "Decrypting…"}
      </span>
    </li>
  );
}

export function Board({ game }: { game: Crackpot }) {
  const { me, attempts, activity, cracked } = game;
  const [draft, setDraft] = useState<number[]>([]);
  const busy = activity.kind !== "idle";
  const canPlay = Boolean(me?.chainOk && me.operator) && !busy && !cracked;

  const push = useCallback(
    (symbol: number) => setDraft((current) => (current.length < CODE_LENGTH ? [...current, symbol] : current)),
    [],
  );
  const pop = useCallback(() => setDraft((current) => current.slice(0, -1)), []);
  const submit = useCallback(() => {
    if (draft.length !== CODE_LENGTH || !canPlay) return;
    void game.submitGuess(draft);
    setDraft([]);
  }, [draft, canPlay, game]);

  useEffect(() => {
    if (!canPlay) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const digit = Number(event.key);
      if (digit >= 1 && digit <= SYMBOLS.length) push(digit - 1);
      else if (event.key === "Backspace") pop();
      else if (event.key === "Enter") submit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canPlay, push, pop, submit]);


  const solved = useMemo(
    () =>
      attempts.filter(
        (attempt): attempt is Attempt & { guess: number[]; clue: number } =>
          attempt.guess !== undefined && attempt.clue !== undefined && attempt.clue !== CLUE_UNPAID,
      ),
    [attempts],
  );
  const remaining = useMemo(() => (solved.length ? remainingCodes(solved) : 4096), [solved]);
  const pendingGuess = activity.kind === "guess" ? activity.guess : undefined;
  const locked = Boolean(me && !me.unlocked);
  const lowChips = me?.balance !== undefined && me.balance < BigInt(ANTE);

  return (
    <div className="board">
      <div className="board-head">
        <h3>Your board</h3>
        <span className="muted">
          {solved.length > 0
            ? `${remaining.toLocaleString("en-US")} of 4,096 codes still fit your clues`
            : "Only you can read what appears here"}
        </span>
      </div>

      {attempts.length === 0 && !pendingGuess ? (
        <p className="empty">
          No guesses yet this round. Pick four symbols below. Repeats are allowed, and so are they in the code.
        </p>
      ) : (
        <ol className="attempts">
          {attempts.map((attempt) => (
            <AttemptRow key={attempt.clueHandle} attempt={attempt} locked={locked} />
          ))}
          {pendingGuess && activity.kind === "guess" && activity.step !== "decrypt" && (
            <li className="attempt">
              <span className="attempt-index">{String(attempts.length + 1).padStart(2, "0")}</span>
              <div className="slots">
                {pendingGuess.map((symbol, i) => (
                  <div key={i} className="tile pending">
                    <Glyph symbol={symbol} />
                  </div>
                ))}
              </div>
              <span className="attempt-note">In flight…</span>
            </li>
          )}
        </ol>
      )}

      {locked && attempts.length > 0 && !busy && (
        <div className="callout">
          <p>
            Your guesses and clues are stored as ciphertext. Sign a permit (no gas) so this browser can decrypt them for
            you.
          </p>
          <button className="btn" onClick={() => void game.unlock()}>
            Unlock my clues
          </button>
        </div>
      )}

      {activity.kind === "guess" && <Steps steps={GUESS_STEPS} active={activity.step} />}
      {activity.kind === "claim" && <Steps steps={CLAIM_STEPS} active={activity.step} />}

      {cracked && activity.kind !== "claim" && (
        <div className="callout win">
          <div>
            <strong>You cracked the code.</strong>
            <p>
              Nobody else knows yet. Claim to prove it on-chain: the contract reveals one encrypted yes/no flag, checks
              the decryption signatures and pays you the pot.
            </p>
          </div>
          <button className="btn primary" disabled={busy} onClick={() => void game.claimPot()}>
            Claim the pot
          </button>
        </div>
      )}

      {!cracked && me?.chainOk && me.operator && (
        <div className={`composer ${busy ? "is-busy" : ""}`}>
          <div className="slots">
            {Array.from({ length: CODE_LENGTH }, (_, i) => (
              <button
                key={i}
                className={`tile draft ${draft[i] === undefined ? "empty" : ""}`}
                onClick={() => setDraft((current) => current.slice(0, i))}
                disabled={!canPlay || draft[i] === undefined}
                aria-label={draft[i] === undefined ? `Slot ${i + 1}, empty` : `Slot ${i + 1}, clear from here`}
              >
                {draft[i] !== undefined && <Glyph symbol={draft[i]} />}
              </button>
            ))}
          </div>
          <div className="palette" role="group" aria-label="Symbols">
            {SYMBOLS.map((symbol, i) => (
              <button
                key={symbol.name}
                className="key"
                onClick={() => push(i)}
                disabled={!canPlay || draft.length >= CODE_LENGTH}
                title={`${symbol.name} (press ${i + 1})`}
              >
                <Glyph symbol={i} size={24} />
                <kbd>{i + 1}</kbd>
              </button>
            ))}
          </div>
          <div className="composer-actions">
            <button className="btn primary" disabled={!canPlay || draft.length !== CODE_LENGTH} onClick={submit}>
              Seal and submit · {ANTE} CHIP
            </button>
            <button className="btn ghost" disabled={!canPlay || draft.length === 0} onClick={pop}>
              Undo
            </button>
            {lowChips && <span className="warn">You have fewer than {ANTE} chips. Unpaid guesses get no clue.</span>}
          </div>
          <div className="legend">
            <span>
              <i className="swatch exact" /> right slot
            </span>
            <span>
              <i className="swatch present" /> wrong slot
            </span>
            <span>
              <i className="swatch absent" /> not in the code
            </span>
          </div>
        </div>
      )}

      {deployment && attempts.length > 0 && (
        <p className="fineprint">
          On-chain your guesses look like <code>{shortHandle(attempts[attempts.length - 1].clueHandle)}…</code>. The
          contract compared them to the code without ever decrypting either.
        </p>
      )}
    </div>
  );
}
