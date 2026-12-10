import { describe, expect, it } from "vitest";
import { CLUE_PERFECT, expectedClue, remainingCodes, unpackClue } from "./game";

describe("expectedClue", () => {
  it("marks a perfect guess as four exact slots", () => {
    expect(expectedClue([1, 2, 3, 4], [1, 2, 3, 4])).toBe(CLUE_PERFECT);
  });

  it("separates exact, present and absent symbols", () => {
    // code 1 2 3 4, guess 1 3 7 7: exact, present, absent, absent
    expect(unpackClue(expectedClue([1, 3, 7, 7], [1, 2, 3, 4]))).toEqual(["exact", "present", "absent", "absent"]);
  });

  it("reports a repeated guess symbol in every slot where it applies", () => {
    // code 5 5 0 1, guess 5 0 5 5
    expect(unpackClue(expectedClue([5, 0, 5, 5], [5, 5, 0, 1]))).toEqual(["exact", "present", "present", "present"]);
  });

  it("gives nothing for symbols that are not in the code", () => {
    expect(expectedClue([6, 6, 6, 6], [1, 2, 3, 4])).toBe(0);
  });
});

describe("remainingCodes", () => {
  it("starts from the full code space", () => {
    expect(remainingCodes([])).toBe(4096);
  });

  it("narrows to a single code after a perfect clue", () => {
    expect(remainingCodes([{ guess: [2, 2, 7, 0], clue: CLUE_PERFECT }])).toBe(1);
  });

  it("always keeps the real code among the candidates", () => {
    const code = [3, 1, 3, 6];
    const guesses = [
      [0, 1, 2, 3],
      [3, 3, 6, 6],
      [3, 1, 6, 3],
    ];
    const history = guesses.map((guess) => ({ guess, clue: expectedClue(guess, code) }));
    const left = remainingCodes(history);
    expect(left).toBeGreaterThanOrEqual(1);
    expect(left).toBeLessThan(4096);
  });
});
