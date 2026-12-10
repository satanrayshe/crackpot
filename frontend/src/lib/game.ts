/** Game rules shared by the UI. These mirror the constants of the Crackpot contract. */
export const CODE_LENGTH = 4;
export const SYMBOL_COUNT = 8;
export const ANTE = 5;
export const SEED = 30;
export const FAUCET_AMOUNT = 100;
export const CLUE_UNPAID = 0xff;
export const CLUE_PERFECT = 0b10101010;

/** Per-slot clue: the symbol is not in the code, is elsewhere in the code, or is exactly right. */
export type SlotClue = "absent" | "present" | "exact";

const SLOT_CLUES: SlotClue[] = ["absent", "present", "exact"];

/** Splits the packed on-chain clue (2 bits per slot) into per-slot values. */
export function unpackClue(clue: number): SlotClue[] {
  return Array.from({ length: CODE_LENGTH }, (_, i) => SLOT_CLUES[(clue >> (2 * i)) & 3] ?? "absent");
}

/** Recomputes the clue the contract must have produced for `guess` against `code`. */
export function expectedClue(guess: number[], code: number[]): number {
  let clue = 0;
  for (let i = 0; i < CODE_LENGTH; i++) {
    const exact = guess[i] === code[i];
    const present = code.includes(guess[i]);
    clue |= ((exact ? 1 : 0) + (present ? 1 : 0)) << (2 * i);
  }
  return clue;
}

/** How many of the 4,096 possible codes are still consistent with the clues seen so far. */
export function remainingCodes(history: { guess: number[]; clue: number }[]): number {
  let count = 0;
  const code = new Array<number>(CODE_LENGTH);
  for (let n = 0; n < SYMBOL_COUNT ** CODE_LENGTH; n++) {
    for (let i = 0; i < CODE_LENGTH; i++) code[i] = Math.floor(n / SYMBOL_COUNT ** i) % SYMBOL_COUNT;
    if (history.every((h) => expectedClue(h.guess, code) === h.clue)) count++;
  }
  return count;
}

export const SYMBOLS = [
  { name: "Sun", color: "#f0b23e" },
  { name: "Moon", color: "#c3cbe6" },
  { name: "Star", color: "#ef7d57" },
  { name: "Drop", color: "#4cace4" },
  { name: "Peak", color: "#6fbf73" },
  { name: "Gem", color: "#b592ee" },
  { name: "Cross", color: "#ea6b90" },
  { name: "Hive", color: "#7fd1c3" },
] as const;

export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function shortHandle(handle: string): string {
  return `${handle.slice(2, 8)} ${handle.slice(8, 14)}`;
}
