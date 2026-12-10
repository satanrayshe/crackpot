/** Number of slots in a code and number of symbols per slot (mirrors the contract constants). */
export const CODE_LENGTH = 4;
export const SYMBOLS = 8;
export const CLUE_UNPAID = 0xff;
export const CLUE_PERFECT = 0b10101010;

/**
 * Reference implementation of the on-chain clue: 2 bits per slot,
 * 0 = absent, 1 = in the code but not in this slot, 2 = exact.
 */
export function expectedClue(guess: number[], code: number[]): number {
  let clue = 0;
  for (let i = 0; i < CODE_LENGTH; i++) {
    const exact = guess[i] === code[i];
    const present = code.includes(guess[i]);
    clue |= ((exact ? 1 : 0) + (present ? 1 : 0)) << (2 * i);
  }
  return clue;
}

/** Splits a packed clue into its per-slot values. */
export function unpackClue(clue: number): number[] {
  return Array.from({ length: CODE_LENGTH }, (_, i) => (clue >> (2 * i)) & 3);
}

/** Every possible code, used by the reference solver. */
export function allCodes(): number[][] {
  const codes: number[][] = [];
  for (let n = 0; n < SYMBOLS ** CODE_LENGTH; n++) {
    codes.push(Array.from({ length: CODE_LENGTH }, (_, i) => Math.floor(n / SYMBOLS ** i) % SYMBOLS));
  }
  return codes;
}
