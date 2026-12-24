import type { DomainObservationRecord } from "../storage/analytics-engine-db.js";

const DAY = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function isCalendarDate(date: string): boolean {
  const ms = Date.parse(`${date}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(ms) && isoDay(ms) === date;
}

/** Calendar-day descriptive statistics. Missing/conflicting days never count as observed absence. */
export function computeItemStatistics(observations: readonly DomainObservationRecord[], input: {
  items: readonly string[]; windowDays: number; cutoffDate: string;
}) {
  if (!isCalendarDate(input.cutoffDate) || !Number.isInteger(input.windowDays) || input.windowDays < 1 || input.windowDays > 180) {
    throw new Error("Invalid calendar statistics window");
  }
  if (!input.items.length || input.items.some(item => !/^\d{2}$/.test(item))) throw new Error("Expected two-digit items");
  const end = Date.parse(`${input.cutoffDate}T00:00:00Z`);
  const startDate = isoDay(end - (input.windowDays - 1) * DAY);
  const byDate = new Map<string, { numbers: string[]; sources: Set<string> }>();
  const conflicts = new Set<string>();
  for (const row of observations) {
    if (!row.validated || !isCalendarDate(row.obsDate) || row.obsDate > input.cutoffDate) continue;
    const raw = row.metrics.lo27 ?? row.metrics.numbers;
    if (!Array.isArray(raw) || !raw.length) continue;
    const numbers = raw.map(value => String(value).trim().padStart(2, "0"));
    if (numbers.some(value => !/^\d{2}$/.test(value))) continue;
    numbers.sort();
    const previous = byDate.get(row.obsDate);
    if (previous && JSON.stringify(previous.numbers) !== JSON.stringify(numbers)) conflicts.add(row.obsDate);
    if (!previous) byDate.set(row.obsDate, { numbers, sources: new Set(row.sourceUrl ? [row.sourceUrl] : []) });
    else if (row.sourceUrl) previous.sources.add(row.sourceUrl);
  }
  for (const date of conflicts) byDate.delete(date);
  const dates = [...byDate.keys()].sort();
  const windowDates = dates.filter(date => date >= startDate);
  const missingDates: string[] = [];
  for (let i = 0; i < input.windowDays; i++) {
    const date = isoDay(end - i * DAY);
    if (!byDate.has(date)) missingDates.push(date);
  }
  const rows = [...new Set(input.items)].map(item => {
    let occurrences = 0;
    let daysWithHits = 0;
    for (const date of windowDates) {
      const count = byDate.get(date)!.numbers.filter(n => n === item).length;
      occurrences += count;
      if (count) daysWithHits++;
    }
    const observedLastSeenDate = [...dates].reverse().find(date => byDate.get(date)!.numbers.includes(item)) ?? null;
    let gapDaysAtLeast = 0;
    let gapExact = false;
    // Only a continuous validated suffix proves how many days the item has been absent.
    for (let ms = end; ; ms -= DAY) {
      const day = byDate.get(isoDay(ms));
      if (!day) break;
      if (day.numbers.includes(item)) { gapExact = true; break; }
      gapDaysAtLeast++;
    }
    return { item, occurrences, daysWithHits, frequencyComplete: missingDates.length === 0,
      observedLastSeenDate, lastSeenDate: gapExact ? observedLastSeenDate : null,
      gapDays: gapExact ? gapDaysAtLeast : null, gapDaysAtLeast, gapExact };
  });
  return { startDate, cutoffDate: input.cutoffDate, windowDays: input.windowDays,
    observedDays: windowDates.length, missingDates, conflictingDates: [...conflicts].filter(d => d >= startDate).sort(),
    sourceUrls: [...new Set(dates.flatMap(date => [...byDate.get(date)!.sources]))],
    rows, complete: missingDates.length === 0 && rows.every(row => row.gapExact) };
}
