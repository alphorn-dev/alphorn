// Shared by the server action and the form, so the field marked invalid matches what the server refuses.

const INT_MAX = 2_147_483_647; // Postgres integer column

export const OVERRIDE_RULE = "A limit override is empty (plan default), -1 (unlimited) or a positive whole number";

/** "" = plan default, -1 = unlimited, else a positive integer. */
export function isValidOverride(v: string | number): boolean {
  if (v === "") return true;
  const n = Number(v);
  return n === -1 || (Number.isInteger(n) && n > 0 && n <= INT_MAX);
}
