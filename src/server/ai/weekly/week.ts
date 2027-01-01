/**
 * ISO 8601 weeks in UTC (S12). A week runs Monday to Sunday and belongs to
 * the year that holds its Thursday, so 2026-12-31 can be in 2027-W01.
 */

const DAY_MS = 86_400_000;

export interface Week {
  /** `2026-W48`. */
  key: string;
  /** The seven days, Monday first, as `YYYY-MM-DD`. */
  days: string[];
}

const WEEK_KEY = /^(\d{4})-W(\d{2})$/;

function startOfUtcDay(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/** Monday (0:00 UTC) of the week that holds `date`. */
function mondayOf(date: Date): number {
  const day = startOfUtcDay(date);
  const weekday = (new Date(day).getUTCDay() + 6) % 7; // Monday = 0
  return day - weekday * DAY_MS;
}

export function isoWeekKey(date: Date): string {
  const thursday = new Date(mondayOf(date) + 3 * DAY_MS);
  const year = thursday.getUTCFullYear();
  const firstThursday = mondayOf(new Date(Date.UTC(year, 0, 4))) + 3 * DAY_MS;
  const week =
    Math.round((thursday.getTime() - firstThursday) / (7 * DAY_MS)) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

function weekStarting(monday: number): Week {
  const days = Array.from({ length: 7 }, (_, i) =>
    new Date(monday + i * DAY_MS).toISOString().slice(0, 10),
  );
  return { key: isoWeekKey(new Date(monday)), days };
}

/** The full week before the one that holds `now`. */
export function previousWeek(now: Date): Week {
  return weekStarting(mondayOf(now) - 7 * DAY_MS);
}

/** Parses `2026-W48`; throws on anything else, including week 53 of a short year. */
export function parseWeekKey(key: string): Week {
  const match = WEEK_KEY.exec(key);
  if (!match) throw new Error(`Invalid week "${key}", expected e.g. 2026-W48`);
  const year = Number(match[1]);
  const week = Number(match[2]);
  const week1Monday = mondayOf(new Date(Date.UTC(year, 0, 4)));
  const result = weekStarting(week1Monday + (week - 1) * 7 * DAY_MS);
  if (week < 1 || result.key !== key) {
    throw new Error(`Week "${key}" does not exist`);
  }
  return result;
}
