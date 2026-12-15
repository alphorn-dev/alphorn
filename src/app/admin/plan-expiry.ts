// Shared by the server action and the plan form, so the field marked invalid matches what the server refuses.

/** A manual plan ends at the end of the chosen day in UTC. */
export function endOfDayUtc(date: string): Date {
  return new Date(`${date}T23:59:59.999Z`);
}

/** `date`: "" (no end) or YYYY-MM-DD from <input type="date">. Null when valid. */
export function planExpiryError(plan: string, date: string): string | null {
  if (date === "") return null;
  if (plan === "free") return "The free plan has no end date";
  const end = endOfDayUtc(date);
  // The round trip refuses dates Date rolls over (2099-02-31 would become March 3).
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(end.getTime()) || end.toISOString().slice(0, 10) !== date) {
    return "Enter a valid date";
  }
  if (end.getTime() <= Date.now()) return "The end date must be in the future";
  return null;
}
