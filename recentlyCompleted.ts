const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const ISO_TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

export interface RecentlyCompletedFields {
  key: string;
  completedAt: string | null | undefined;
  lastVisitedAt: string | null | undefined;
  eligible: boolean;
}

/** Epoch milliseconds, or null unless the value is a real ISO date-time with a zone. */
function parseIso(value: string | null | undefined): number | null {
  const match = value ? ISO_TIMESTAMP.exec(value) : null;
  if (!value || !match) return null;
  // Date.parse can roll an impossible day such as Feb 30 into the next month.
  const daysInMonth = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate();
  if (Number(match[3]) > daysInMonth) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

/**
 * Eligible threads completed in the trailing seven days (both ends inclusive)
 * and not visited since, newest first, one per key. An unreadable
 * `lastVisitedAt` counts as never visited.
 */
export function recentlyCompleted<T>(
  threads: readonly T[],
  now: number,
  read: (thread: T) => RecentlyCompletedFields,
): T[] {
  const newestByKey = new Map<string, { thread: T; completedAt: number }>();

  for (const thread of threads) {
    const fields = read(thread);
    if (!fields.eligible) continue;

    const completedAt = parseIso(fields.completedAt);
    if (completedAt === null) continue;
    if (!(completedAt >= now - WINDOW_MS && completedAt <= now)) continue;

    const visitedAt = parseIso(fields.lastVisitedAt);
    if (visitedAt !== null && visitedAt >= completedAt) continue;

    const existing = newestByKey.get(fields.key);
    if (existing && existing.completedAt >= completedAt) continue;
    newestByKey.set(fields.key, { thread, completedAt });
  }

  return [...newestByKey.values()]
    .sort((a, b) => b.completedAt - a.completedAt)
    .map((entry) => entry.thread);
}
