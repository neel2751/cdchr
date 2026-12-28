import { entryKind } from "@/lib/rotaCategories";

/**
 * Keeping a saved weekly rota in step with approved leave.
 *
 * A new rota is filled in around the leave already approved, but once saved it
 * stays as saved: leave approved afterwards left the shift in place, and leave
 * rolled back left the day saying "Holiday". This works out the difference
 * between the two, day by day, so a screen can offer it as one click.
 *
 * It compares rather than remembers. Nothing records "this suggestion is
 * waiting", so one that was closed, or leave approved by somebody who cannot
 * edit the rota, is simply still a difference the next time anybody looks.
 *
 * Plain module, not "use server": the rota table uses it too.
 */

/** What a rota day says when its person is on approved leave. */
export const ON_LEAVE = "Holiday";

/** "2026-06-08" from a date, or from a string that starts with one. */
export function dayKey(value) {
  if (!value) return "";
  if (typeof value === "string") return value.slice(0, 10);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

/** Whole days on from a UTC midnight, whatever the clocks do in between. */
export function addUtcDays(date, days) {
  return new Date(new Date(date).getTime() + days * 24 * 60 * 60 * 1000);
}

/**
 * The parts of a day that make up its shift. `beforeLeave` is left out, so
 * marking a day twice cannot nest one shift inside another.
 */
function shiftOf(entry = {}) {
  const { category, kind, label, startTime, endTime, site } = entry;
  return Object.fromEntries(
    Object.entries({ category, kind, label, startTime, endTime, site }).filter(
      ([, value]) => value !== undefined && value !== null
    )
  );
}

/** The day as leave, keeping the shift it replaces so it can be put back. */
export function markOnLeave(entry) {
  const already = entry?.category === ON_LEAVE;
  const before = already ? entry.beforeLeave : shiftOf(entry);
  return {
    date: entry.date,
    day: entry.day,
    category: ON_LEAVE,
    kind: "off",
    startTime: "00:00",
    endTime: "00:00",
    ...(before?.category ? { beforeLeave: before } : {}),
  };
}

/**
 * The day as a shift again: the one leave replaced or, when the rota was made
 * after the leave was approved and there never was one, `fallback`.
 */
export function putShiftBack(entry, fallback) {
  const shift = entry?.beforeLeave?.category ? entry.beforeLeave : fallback;
  return { date: entry.date, day: entry.day, ...shiftOf(shift) };
}

/**
 * What would bring one person's week into step with their approved leave.
 *
 *   a working day they are now off all day     → "leave"
 *   a "Holiday" with no approved leave behind  → "restore"
 *
 * Everything else is left alone: a day already off, a day somebody has since
 * changed by hand, and a half day — the rota has one shift a day and nothing
 * says where this company's day divides, so whoever runs the rota sets the
 * hours.
 *
 * @param {object[]} schedule the saved days
 * @param {{full: string[]}|undefined} leave from summariseLeave()
 * @param {object} fallback the shift to suggest when there was none
 */
export function leaveChanges(schedule, leave, fallback) {
  if (!Array.isArray(schedule)) return [];
  const off = new Set(leave?.full || []);
  const changes = [];
  for (const entry of schedule) {
    const date = dayKey(entry?.date);
    if (!date) continue;
    const kind = entryKind(entry);
    if (off.has(date)) {
      if (kind === "work" || kind === "place") {
        changes.push({ date, day: entry.day, action: "leave", from: entry, to: markOnLeave(entry) });
      }
    } else if (entry.category === ON_LEAVE) {
      changes.push({
        date,
        day: entry.day,
        action: "restore",
        from: entry,
        to: putShiftBack(entry, fallback),
        // No shift was kept, so this is a suggestion and the screen says so.
        guessed: !entry.beforeLeave?.category,
      });
    }
  }
  return changes;
}

/**
 * Each person's leave as the rota needs it, from their leave requests.
 *
 * A morning and an afternoon booked separately are a whole day off.
 *
 * @param {object[]} requests Approved and Pending requests
 * @returns {Map<string, {full: string[], half: {date: string, half: string}[], pending: string[]}>}
 */
export function summariseLeave(requests = []) {
  const people = new Map();
  for (const request of requests) {
    const id = String(request.employeeId);
    if (!people.has(id)) {
      people.set(id, { full: new Set(), halves: new Map(), pending: new Set() });
    }
    const person = people.get(id);
    for (const value of request.leaveDates || []) {
      const date = dayKey(value);
      if (request.leaveStatus === "Pending") person.pending.add(date);
      else if (request.leaveStatus !== "Approved") continue;
      else if (!request.isHalfDay) person.full.add(date);
      else {
        const halves = person.halves.get(date) || new Set();
        halves.add(request.halfDayType || "First Half");
        person.halves.set(date, halves);
        if (halves.size === 2) person.full.add(date);
      }
    }
  }
  return new Map(
    [...people].map(([id, { full, halves, pending }]) => [
      id,
      {
        full: [...full],
        half: [...halves]
          .filter(([date]) => !full.has(date))
          .map(([date, set]) => ({ date, half: [...set][0] })),
        pending: [...pending],
      },
    ])
  );
}
