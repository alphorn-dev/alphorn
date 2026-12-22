import { RE2JS } from "re2js";

/**
 * RE2 matching costs program size times input length, so both are bounded: the
 * receiver evaluates filters synchronously on the hot path. One regex at both
 * limits takes about 40 ms, a filter at MAX_FILTER_REGEX_SIZE about 150 ms.
 */
export const MAX_REGEX_SIZE = 250;
export const MAX_FILTER_REGEX_SIZE = 1000;
/** Longest stored message; only payload values can be longer. */
const MAX_REGEX_INPUT = 4000;
/** Compiling is what expands `{n,m}`, so larger patterns are refused before it. */
const MAX_EXPANDED_SIZE = 4000;

const TOKEN =
  /\\Q([\s\S]*?)(?:\\E|$)|\\x\{[^}]*\}|\\[\s\S]|\[\^?\]?(?:\[:\^?\w+:\]|\\[\s\S]|[^\]\\])*\]|\{(\d+)(?:,(\d*))?\}|[\s\S]/g;

/** Estimate the program size of a pattern with its counted repetitions expanded, without compiling it. */
function expandedSize(pattern: string): number {
  const outer: number[] = [];
  let total = 0;
  let last = 0;
  for (const [token, literal, min, max] of pattern.matchAll(TOKEN)) {
    if (token === "(") {
      outer.push(total);
      total = last = 0;
    } else if (token === ")") {
      last = total + 2;
      total = (outer.pop() ?? 0) + last;
    } else if (min !== undefined) {
      const repeated = last * Math.max(Number(min), Number(max ?? 0), 1);
      total += repeated - last;
      last = repeated;
    } else {
      // A quantifier applies to the last character only, also after \Q...\E.
      last = "*+?".includes(token) ? last + 1 : 1;
      total += literal?.length ?? 1;
    }
  }
  return outer.reduce((sum, size) => sum + size, total);
}

/**
 * Compile a user-supplied filter regex with RE2 semantics: matching is linear
 * in the input length, so no pattern can backtrack catastrophically.
 * Backreferences and lookarounds are not supported and yield null, as do
 * patterns too large to compile safely.
 */
function compileFilterRegex(pattern: string): RE2JS | null {
  if (expandedSize(pattern) > MAX_EXPANDED_SIZE) return null;
  try {
    return RE2JS.compile(pattern, RE2JS.CASE_INSENSITIVE);
  } catch {
    return null;
  }
}

/** Program size of a pattern for save-time validation: Infinity if too large to compile, null if invalid. */
export function filterRegexSize(pattern: string): number | null {
  if (expandedSize(pattern) > MAX_EXPANDED_SIZE) return Infinity;
  return compileFilterRegex(pattern)?.programSize() ?? null;
}

/** Matching work (program size times characters) left for one filter evaluation. */
export interface RegexBudget {
  left: number;
}

export function createRegexBudget(): RegexBudget {
  return { left: MAX_FILTER_REGEX_SIZE * MAX_REGEX_INPUT };
}

/**
 * Test a filter regex against the first MAX_REGEX_INPUT characters. Filters
 * stored before the size limits existed can exceed them; they get
 * proportionally less input, down to not matching once the budget is used up.
 */
export function testFilterRegex(pattern: string, text: string, budget: RegexBudget): boolean {
  if (budget.left <= 0) return false;
  const regex = compileFilterRegex(pattern);
  if (!regex) return false;
  const size = regex.programSize();
  const maxInput = Math.floor(
    Math.min(MAX_REGEX_INPUT, (MAX_REGEX_SIZE * MAX_REGEX_INPUT) / size, budget.left / size)
  );
  const input = text.slice(0, maxInput);
  // Compiling costs about as much as matching a few hundred characters.
  budget.left -= size * Math.max(input.length, 500);
  // find() rather than test(): test() builds a DFA, which is several times
  // slower on hostile input, even for small patterns.
  return regex.matcher(input).find();
}
