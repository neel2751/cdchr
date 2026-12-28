import AttendanceCategoryModel from "@/models/attendanceCategoryModel";
import LeaveRequestModel from "@/models/leaveRequestModel";
import WeeklyRotaModel from "@/models/weeklyRotaModel";
import WeeklyRotaVersionModel from "@/models/weeklyRotaVersionModel";
import { isWriteConflict } from "@/lib/mongodb";
import { addUtcDays, summariseLeave } from "@/lib/rotaLeave";

/**
 * Writing a new version of a saved rota, and reading the leave that falls on
 * it. Shared by the rota screen's own save (weeklyRotaServer.js) and the
 * one-click leave update (rotaLeaveServer.js), so both keep the same history.
 *
 * NOT "use server": nothing here asks who is calling. The actions do.
 */

/** Only what a rota stores. The screens add leave badges and error marks. */
export function rotaRows(data) {
  if (!Array.isArray(data)) return [];
  return data.map(({ _id, employeeId, employeeName, schedule }) => ({
    // A saved row keeps its id; without it every save would issue new ones.
    ...(_id ? { _id } : {}),
    employeeId,
    employeeName,
    schedule,
  }));
}

/**
 * The submitted rows, plus anybody on the saved rota they leave out.
 *
 * No screen can take a person off a saved rota, so somebody missing was never
 * removed on purpose: they have left, or been hidden from the timesheet, and
 * the form did not list them. Saving used to delete their week.
 */
export function keepEveryone(savedRows = [], submittedRows = []) {
  const submitted = new Set(submittedRows.map((row) => String(row.employeeId)));
  const missing = savedRows.filter((row) => !submitted.has(String(row.employeeId)));
  return [...submittedRows, ...rotaRows(missing)];
}

/** How many people's weeks an edit changed, for the history and the audit log. */
function summarizeRotaChange(before, after) {
  const keyOf = (e) => String(e?.employeeId || e?.employeeName || "");
  const saved = new Map(
    (before || []).map((e) => [keyOf(e), JSON.stringify(e?.schedule ?? null)])
  );
  const changed = after.filter(
    (e) => saved.get(keyOf(e)) !== JSON.stringify(e?.schedule ?? null)
  ).length;
  return `${changed} of ${after.length} employees changed`;
}

export const ROTA_CHANGED_MESSAGE =
  "This rota was changed by somebody else while you had it open. Close it, open it again and make your change there.";

/** What to tell somebody whose rota change did not go through. */
export const rotaSaveMessage = (message) =>
  isWriteConflict(message) ? ROTA_CHANGED_MESSAGE : message;

/**
 * Save a new version of a rota and its history entry. Must run in a
 * transaction.
 *
 * The write is conditional on the version that was read, so two saves at once
 * cannot both succeed with the second silently undoing the first.
 *
 * @throws when the rota has moved on since `existing` was read
 */
export async function writeRotaVersion({
  existing,
  attendanceData,
  weekStartDate = existing.weekStartDate,
  actor,
  reason,
  session,
}) {
  const rotaId = existing._id;
  const saved = await WeeklyRotaVersionModel.countDocuments({ rotaId }).session(session);

  // Make sure the history has a baseline. Rotas created before versioning
  // existed have no v1 snapshot, so capture the current (pre-edit) content
  // before recording the new state — otherwise it is lost the first time
  // someone edits an old rota.
  if (saved === 0) {
    await WeeklyRotaVersionModel.create(
      [
        {
          rotaId,
          weekStartDate: existing.weekStartDate,
          version: 1,
          changeType: "created",
          attendanceData: existing.attendanceData,
          approvedStatus: existing.approvedStatus,
          approvedCount: existing.approvedCount,
          changedById: existing.approvedBy,
          reason: "Initial snapshot (captured at first edit after versioning)",
        },
      ],
      { session }
    );
  }

  const version = Math.max(saved, existing.version || 1) + 1;
  const approvedCount = (existing.approvedCount || 0) + 1;
  const written = await WeeklyRotaModel.updateOne(
    {
      _id: rotaId,
      version: existing.version === undefined ? { $exists: false } : existing.version,
    },
    {
      $set: {
        attendanceData,
        weekStartDate,
        approvedStatus: "Approved",
        approvedBy: actor?._id,
        approvedCount,
        approvedDate: new Date(),
        version,
      },
    },
    { session }
  );
  if (!written.matchedCount) throw new Error(ROTA_CHANGED_MESSAGE);

  const summary = summarizeRotaChange(existing.attendanceData, attendanceData);
  await WeeklyRotaVersionModel.create(
    [
      {
        rotaId,
        weekStartDate: new Date(weekStartDate),
        version,
        changeType: "updated",
        attendanceData,
        approvedStatus: "Approved",
        approvedCount,
        changedById: actor?._id,
        changedByName: actor?.name,
        changedByEmail: actor?.email,
        changedByRole: actor?.role,
        reason,
        summary,
      },
    ],
    { session }
  );
  return { version, summary };
}

/** Everybody's live leave between two days, inclusive. See summariseLeave(). */
export async function leaveBetween(start, end, session) {
  const requests = await LeaveRequestModel.find({
    leaveStatus: { $in: ["Approved", "Pending"] },
    isDeleted: { $ne: true },
    leaveStartDate: { $lte: new Date(end) },
    leaveEndDate: { $gte: new Date(start) },
  })
    .select("employeeId leaveDates leaveStatus isHalfDay halfDayType")
    .session(session || null)
    .lean();
  return summariseLeave(requests);
}

/** Everybody's live leave across these rotas' weeks. */
export async function leaveForRotas(rotas, session) {
  if (!rotas.length) return new Map();
  const starts = rotas.map((rota) => new Date(rota.weekStartDate).getTime());
  return leaveBetween(
    new Date(Math.min(...starts)),
    addUtcDays(Math.max(...starts), 6),
    session
  );
}

/** One person's leave in the shape the rota table's badges read. */
export function leaveBadges(leave) {
  return {
    approvedLeaveDates: leave?.full || [],
    halfDayLeave: leave?.half || [],
    pendingLeaveDates: leave?.pending || [],
  };
}

/** The company's everyday working shift, to suggest when none was kept. */
export async function everydayShift(session) {
  const category = await AttendanceCategoryModel.findOne({
    kind: "work",
    isDeleted: false,
    isActive: true,
  })
    .sort({ sortOrder: 1, createdAt: 1 })
    .session(session || null)
    .lean();
  return {
    category: category?.attendanceCategoryValue || "OFFICE",
    kind: "work",
    ...(category ? { label: category.attendanceCategoryName } : {}),
    startTime: category?.startTime || "09:00",
    endTime: category?.endTime || "17:00",
  };
}
