import { describe, expect, it } from "vitest"
import { byDay, dayName, sameDay } from "./day.ts"

const at = (day: number, hours: number, minutes: number) => new Date(2026, 10, day, hours, minutes).getTime()

describe("day names", () => {
  it("names a day: Today, Yesterday, else the date (with the year when it isn't this one)", () => {
    const now = at(15, 21, 0)
    expect(dayName(at(15, 0, 5), now)).toBe("Today")
    expect(dayName(at(14, 23, 59), now)).toBe("Yesterday")
    expect(dayName(at(3, 9, 0), now)).toBe("Tuesday, Nov 3")
    expect(dayName(new Date(2025, 11, 31, 12).getTime(), now)).toBe("Wednesday, Dec 31, 2025")
  })

  it("tells whether two times fall on the same local day", () => {
    expect(sameDay(at(15, 0, 0), at(15, 23, 59))).toBe(true)
    expect(sameDay(at(14, 23, 59), at(15, 0, 0))).toBe(false)
  })
})

describe("byDay", () => {
  it("groups items, newest first, by the day of the time `at` reads, keeping their order", () => {
    const now = at(15, 21, 0)
    const builds = [{ n: 4, startedAt: at(15, 18, 0) }, { n: 3, startedAt: at(15, 9, 0) }, { n: 2, startedAt: at(13, 22, 0) }, { n: 1, startedAt: at(13, 8, 0) }]
    expect(byDay(builds, (b) => b.startedAt, now).map((g) => [g.day, g.items.map((b) => b.n)])).toEqual([
      ["Today", [4, 3]],
      ["Friday, Nov 13", [2, 1]],
    ])
    expect(byDay([], (b: { ts: number }) => b.ts, now)).toEqual([])
  })
})
