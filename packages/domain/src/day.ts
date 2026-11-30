// Local days: the day headers on the Builds page (CEL-50) and the Activity tab (CEL-45).

const startOfDay = (ms: number): number => {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/** Whether two times fall on the same day in local time. */
export const sameDay = (a: number, b: number): boolean => startOfDay(a) === startOfDay(b)

/** A day in local time: "Today", "Yesterday", "Tuesday, Nov 3", or "Wednesday, Dec 31, 2025" in another year. */
export const dayName = (ms: number, now: number): string => {
  const day = startOfDay(ms)
  const today = startOfDay(now)
  if (day === today) return "Today"
  if (day === startOfDay(today - 1)) return "Yesterday"
  const at = new Date(ms)
  return at.toLocaleDateString("en-US", {
    weekday: "long",
    month: "short",
    day: "numeric",
    ...(at.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
  })
}

/** Items, newest first, in groups by the day of the time `at` reads from each; the order within a day is kept. */
export const byDay = <T>(
  items: ReadonlyArray<T>,
  at: (item: T) => number,
  now: number,
): ReadonlyArray<{ readonly day: string; readonly items: ReadonlyArray<T> }> => {
  const groups: Array<{ day: string; items: T[] }> = []
  for (const item of items) {
    const day = dayName(at(item), now)
    const last = groups.at(-1)
    if (last?.day === day) last.items.push(item)
    else groups.push({ day, items: [item] })
  }
  return groups
}
