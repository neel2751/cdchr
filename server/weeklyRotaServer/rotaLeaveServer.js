"use server";

import { format } from "date-fns";
import { connect } from "@/db/db";
import { permissionRefusal } from "@/lib/actionAccess";
import { recordAudit, withAudit } from "@/lib/audit";
import { isValidObjectId, withRetriedTransaction } from "@/lib/mongodb";
import { featureRefusal } from "@/lib/requireFeature";
import { addUtcDays, dayKey, leaveChanges } from "@/lib/rotaLeave";
import WeeklyRotaModel from "@/models/weeklyRotaModel";
import { getServerSideProps } from "../session/session";
import { stampRotaEntries } from "./rotaCategoryStore";
import {
  everydayShift,
  leaveForRotas,
  rotaRows,
  ROTA_CHANGED_MESSAGE,
  writeRotaVersion,
} from "./rotaStore";

/**
 * Offering, and making, the changes that bring saved rotas into step with
 * approved leave. What counts as a change is lib/rotaLeave.js.
 *
 * Both actions belong to the rota, not to leave: approving somebody's holiday
 * is not permission to edit the rota. An approver without it is not offered
 * the update, and whoever runs the rota sees it on the rota page instead.
 */

/** The rota table on /admin/weeklyRota. */
const OWNS_ROTA = ["/admin/weeklyRota"];

async function refusal() {
  return (
    (await permissionRefusal(OWNS_ROTA)) ||
    (await featureRefusal("weeklyRota")) ||
    (await featureRefusal("leave"))
  );
}

/** Today in the UK, as the rota writes its days. */
const todayKey = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());

/** Midnight UTC of a "2026-06-08" key. */
const atMidnight = (key) => new Date(`${key}T00:00:00.000Z`);

/**
 * The changes waiting on saved rotas.
 *
 *   { employeeId, dates }  one person on certain days — just after their leave
 *                          was approved, added or rolled back
 *   {}                     everybody, from today on — for the rota page. Past
 *                          weeks are left out: they are a record of what
 *                          happened, not something to keep nagging about.
 */
export async function getRotaLeaveChanges({ employeeId, dates } = {}) {
  const denied = await refusal();
  if (denied) return denied;

  try {
    await connect();
    const onePerson = employeeId !== undefined || dates !== undefined;
    const keys = Array.isArray(dates)
      ? [...new Set(dates.map(dayKey))].filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key)).sort()
      : [];
    if (onePerson && (!isValidObjectId(employeeId) || !keys.length)) {
      return { success: false, message: "Choose an employee and their dates" };
    }

    const from = onePerson ? keys[0] : todayKey();
    const rotas = await WeeklyRotaModel.find({
      isDeleted: { $ne: true },
      weekStartDate: {
        $gte: addUtcDays(atMidnight(from), -6),
        ...(onePerson ? { $lte: atMidnight(keys.at(-1)) } : {}),
      },
    })
      .sort({ weekStartDate: 1 })
      .lean();

    const [leave, fallback] = await Promise.all([leaveForRotas(rotas), everydayShift()]);
    const wanted = new Set(keys);
    const updates = [];
    for (const rota of rotas) {
      for (const row of rota.attendanceData || []) {
        const id = String(row.employeeId);
        if (onePerson && id !== String(employeeId)) continue;
        const changes = leaveChanges(row.schedule, leave.get(id), fallback).filter(
          ({ date }) => (onePerson ? wanted.has(date) : date >= from)
        );
        if (!changes.length) continue;
        updates.push({
          rotaId: String(rota._id),
          weekStartDate: rota.weekStartDate,
          employeeId: id,
          employeeName: row.employeeName,
          changes,
        });
      }
    }
    return { success: true, data: JSON.stringify(updates), totalCount: updates.length };
  } catch (error) {
    console.log("getRotaLeaveChanges error:", error?.message);
    return { success: false, message: "Could not compare the rota with leave" };
  }
}

/** "5 Jan, 6 Jan" */
const listDays = (changes) =>
  changes.map(({ date }) => format(new Date(`${date}T12:00:00`), "d MMM")).join(", ");

/** Why the rota changed, for its history. Says "leave", never which type. */
function reasonFor(people) {
  const say = (action, words) =>
    people
      .map(({ name, changes }) => [name, changes.filter((c) => c.action === action)])
      .filter(([, changes]) => changes.length)
      .map(([name, changes]) => `${name} ${words} ${listDays(changes)}`);
  return [...say("leave", "on approved leave"), ...say("restore", "no longer on leave, back on")].join(
    "; "
  );
}

/**
 * Make the chosen changes, as a new version of each rota.
 *
 * The browser sends which days, never what to change them to: that is worked
 * out again here from the leave and the rota as they are now. A day that has
 * since been changed by hand, or whose leave has gone, is left alone.
 *
 * @param {{ rotaId: string, employeeId: string, dates: string[] }[]} updates
 */
export const applyRotaLeaveChanges = withAudit(
  "WeeklyRota.leaveUpdate",
  async (updates) => {
    const denied = await refusal();
    if (denied) return denied;

    const chosen = (Array.isArray(updates) ? updates : []).filter(
      (u) => isValidObjectId(u?.rotaId) && isValidObjectId(u?.employeeId) && u?.dates?.length
    );
    if (!chosen.length) {
      return { success: false, message: "Choose at least one day to update" };
    }

    await connect();
    const { props } = await getServerSideProps();
    const actor = props?.session?.user;

    const result = await withRetriedTransaction(async (session) => {
      const fallback = await everydayShift(session);
      const done = [];
      for (const rotaId of new Set(chosen.map((u) => String(u.rotaId)))) {
        const rota = await WeeklyRotaModel.findOne({ _id: rotaId, isDeleted: { $ne: true } })
          .session(session)
          .lean();
        if (!rota) continue;

        const days = new Map();
        for (const u of chosen.filter((u) => String(u.rotaId) === rotaId)) {
          const id = String(u.employeeId);
          days.set(id, new Set([...(days.get(id) || []), ...u.dates.map(dayKey)]));
        }

        const leave = await leaveForRotas([rota], session);
        const people = [];
        const rows = [];
        for (const row of rotaRows(rota.attendanceData)) {
          const id = String(row.employeeId);
          const changes = leaveChanges(row.schedule, leave.get(id), fallback).filter(({ date }) =>
            days.get(id)?.has(date)
          );
          if (!changes.length) {
            rows.push(row);
            continue;
          }
          // Only the days being changed: everybody else's keep the category
          // names they were saved with.
          const [{ schedule: stamped }] = await stampRotaEntries([
            { schedule: changes.map((c) => c.to) },
          ]);
          const byDate = new Map(stamped.map((entry) => [entry.date, entry]));
          rows.push({
            ...row,
            schedule: row.schedule.map((entry) => byDate.get(entry?.date) || entry),
          });
          people.push({ name: row.employeeName, changes });
        }
        if (!people.length) continue;

        const reason = reasonFor(people);
        const { version } = await writeRotaVersion({
          existing: rota,
          attendanceData: rows,
          actor,
          reason,
          session,
        });
        done.push({ rotaId, version, reason, days: people.flatMap((p) => p.changes).length });
      }
      if (!done.length) {
        throw new Error("Nothing to update: the rota already matches the approved leave.");
      }
      return { success: true, done };
    }, ROTA_CHANGED_MESSAGE);
    if (!result.success) return { success: false, message: result.message };

    const { done } = result;
    const days = done.reduce((total, d) => total + d.days, 0);
    recordAudit({
      entityId: done[0].rotaId,
      after: { rotas: done },
      description: `Rota updated from leave: ${done.map((d) => `v${d.version} ${d.reason}`).join(" | ")}`,
    });
    return {
      success: true,
      message: `Rota updated: ${days} day${days === 1 ? "" : "s"} changed`,
    };
  },
  { module: "WeeklyRota" }
);
