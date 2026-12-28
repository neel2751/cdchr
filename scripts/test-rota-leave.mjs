/**
 * Leave and the weekly rota, together.
 *
 * What has to hold:
 *
 *   - THE POINT: leave approved after a rota was saved can be put on it in one
 *     step, and rolling the leave back puts the very same shift back;
 *   - only the chosen person's chosen days change, and a day already off, a
 *     half day, or a day changed by hand since is left alone;
 *   - every change is a new version of the rota with a reason, and an older
 *     copy of the week cannot be saved over it;
 *   - approving and rejecting only work on a Pending request, say so when they
 *     fail, and belong to whoever runs leave;
 *   - a booking either happens completely or not at all, and says when part of
 *     it is unpaid;
 *   - an ordinary employee sees nobody else's leave or rota;
 *   - saving a week keeps the people who have since left on it.
 *
 * Needs a LOCAL replica-set database — it writes, and removes what it made.
 *
 *   MONGO_DB_URL="mongodb://127.0.0.1:27017/cdchr_rota_leave?replicaSet=rs0&directConnection=true" \
 *   npm run rota:test:leave
 */
import assert from "node:assert";
import dotenv from "dotenv";
import mongoose from "mongoose";

dotenv.config();

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push(["pass", name]);
  } catch (e) {
    results.push(["FAIL", `${name} — ${e.message}`]);
  }
}

const uniq = () => Math.random().toString(36).slice(2, 8);
const DAY = 24 * 60 * 60 * 1000;
const key = (date) => new Date(date).toISOString().slice(0, 10);

async function main() {
  const uri = process.env.MONGO_DB_URL;
  if (!uri || !/127\.0\.0\.1|localhost/.test(uri)) {
    console.error("Set MONGO_DB_URL to a LOCAL database. This script writes.");
    process.exit(1);
  }
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });

  const { actAs } = await import("@/scripts/lib/session-stub");
  const { runWithTenant } = await import("@/lib/tenantContext");
  const Company = (await import("@/models/companyModel")).default;
  const RoleType = (await import("@/models/roleTypeModel")).default;
  const RoleBased = (await import("@/models/rolebasedModel")).default;
  const OfficeEmploye = (await import("@/models/officeEmployeeModel")).default;
  const LeaveCategory = (await import("@/models/leaveCategoryModel")).default;
  const LeaveSetting = (await import("@/models/leaveSettingModel")).default;
  const CommonLeave = (await import("@/models/commonLeaveModel")).default;
  const LeaveRequest = (await import("@/models/leaveRequestModel")).default;
  const Rota = (await import("@/models/weeklyRotaModel")).default;
  const RotaVersion = (await import("@/models/weeklyRotaVersionModel")).default;
  const Category = (await import("@/models/attendanceCategoryModel")).default;
  const { addStarterCategories } = await import("@/server/weeklyRotaServer/rotaCategoryStore");
  const { completeLeaveSetup } = await import("@/server/leaveServer/leaveSetupServer");
  const { storeEmployeeLeaveData, adminEmployeeLeaveRequest } = await import(
    "@/server/leaveServer/leaveRequestServer"
  );
  const { handleEmployeeLeaveStatus, rejectPastLeaveRequest, rollbackLeaveRequest, getLeaveRequestDataAdmin } =
    await import("@/server/leaveServer/getLeaveServer");
  const rotaActions = await import("@/server/weeklyRotaServer/weeklyRotaServer");
  const { handleWeeklyRotaWithStatus, getWeeklyRotaForSuperAdmin, getLastWeekRotaForEmployee } = rotaActions;
  const { getRotaLeaveChanges, applyRotaLeaveChanges } = await import(
    "@/server/weeklyRotaServer/rotaLeaveServer"
  );
  const attendance = await import("@/server/officeAttendanceServer/officeAttendance");
  const { currentLeaveYear } = await import("@/lib/leaveYear");
  const { leaveChanges, markOnLeave, putShiftBack, summariseLeave } = await import("@/lib/rotaLeave");

  /* ---------------------------------------------------------------- setup */

  const company = await Company.create({ name: `Rota Leave Test ${uniq()}` });
  const tenantId = String(company._id);
  const inTenant = (fn) => runWithTenant(tenantId, fn);
  const department = await inTenant(() =>
    RoleType.create({ roleTitle: `RL ${uniq()}`, isActive: true, delete: false }),
  );
  const hire = async (name, isSuperAdmin = false) => {
    const email = `${name.toLowerCase()}.${uniq()}@rota-leave-test.invalid`;
    const doc = await inTenant(() =>
      OfficeEmploye.create({
        name,
        email,
        phoneNumber: Number(`77${Math.floor(Math.random() * 100000000)}`),
        password: "$2a$10$notarealhashnotarealhashno",
        roleType: "Staff",
        department: department._id,
        company: company._id,
        employeType: "Full-Time",
        immigrationType: "British",
        joinDate: new Date(2020, 0, 1),
        dayPerWeek: 5,
        isActive: true,
        isSuperAdmin,
        delete: false,
      }),
    );
    return { _id: String(doc._id), name, email, role: isSuperAdmin ? "superAdmin" : "user", tenantId };
  };
  const boss = await hire("Boss", true);
  const sam = await hire("Sam");
  const kim = await hire("Kim");
  // Runs leave, but not the rota.
  const approver = { ...(await hire("Approver")), role: "admin" };
  await inTenant(() =>
    RoleBased.create({
      name: "Approver",
      employeeId: approver._id,
      permissions: ["/admin/leaveManagement"],
      isDeleted: false,
    }),
  );
  await inTenant(() => addStarterCategories({ site: "Site" }));

  const as = (user, fn) =>
    inTenant(async () => {
      actAs(user);
      try {
        return await fn();
      } finally {
        actAs(null);
      }
    });
  const setup = await as(boss, () => completeLeaveSetup({ leaveYearStartMonth: 4, leaveTypeKeys: [] }));
  assert.ok(setup.success, setup.message);

  // Four weeks from next Monday. The setup generates the leave year that is
  // current, so those weeks have to be inside it — see the check below.
  const leaveYear = await inTenant(() => currentLeaveYear());
  const today = new Date(`${key(new Date())}T00:00:00.000Z`);
  const monday = new Date(today.getTime() + (((8 - today.getUTCDay()) % 7) || 7) * DAY);
  const day = (n, week = 0) => key(monday.getTime() + (week * 7 + n) * DAY);
  if (monday < new Date(Date.UTC(monday.getUTCFullYear(), 3, 1)) && new Date(day(6, 3)) >= new Date(Date.UTC(monday.getUTCFullYear(), 3, 1))) {
    console.error("These four weeks cross 1 April, into a leave year not generated yet. Run this again in April.");
    process.exit(1);
  }
  const NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  const week = (w, overrides = {}) =>
    NAMES.map((name, i) => ({
      date: day(i, w),
      day: name,
      ...(i < 5
        ? { category: "OFFICE", startTime: "08:30", endTime: "16:45" }
        : { category: "OFF", startTime: "00:00", endTime: "00:00" }),
      ...(overrides[i] || {}),
    }));
  const saveRota = (w, rows, ...rest) =>
    as(boss, () => handleWeeklyRotaWithStatus(rows, day(0, w), ...rest));
  const row = (person, w, overrides) => ({
    employeeId: person._id,
    employeeName: person.name,
    schedule: week(w, overrides),
  });
  const rotaOf = (w) =>
    inTenant(() => Rota.findOne({ weekStartDate: new Date(`${day(0, w)}T00:00:00.000Z`) }).lean());
  const dayOf = (rota, person, i) =>
    rota.attendanceData.find((r) => String(r.employeeId) === person._id).schedule[i];
  const balance = (person, type = "Annual Leave") =>
    inTenant(async () => {
      const doc = await CommonLeave.findOne({ employeeId: person._id, leaveYear }).lean();
      return doc.leaveData.find((r) => r.leaveType === type);
    });
  const requestOn = (person, date, status = { $in: ["Pending", "Approved"] }) =>
    inTenant(() =>
      LeaveRequest.findOne({ employeeId: person._id, leaveDates: new Date(date), leaveStatus: status }).lean(),
    );
  const book = async (person, dates, extra = {}) => {
    const res = await as(person, () =>
      storeEmployeeLeaveData({ leaveType: "Annual Leave", dayLength: "full", leaveDates: dates, ...extra }),
    );
    assert.equal(res.success, true, res.message);
    return requestOn(person, dates[0]);
  };
  const decide = (user, id, leaveStatus) =>
    as(user, () => handleEmployeeLeaveStatus({ leaveId: String(id), leaveStatus }));
  const waiting = async (person, dates) => {
    const res = await as(boss, () => getRotaLeaveChanges({ employeeId: person._id, dates }));
    assert.equal(res.success, true, res.message);
    return JSON.parse(res.data);
  };
  const apply = (updates, user = boss) =>
    as(user, () =>
      applyRotaLeaveChanges(
        updates.map((u) => ({ ...u, dates: u.dates || u.changes.map((c) => c.date) })),
      ),
    );

  /* ---------------------------------------------------------------- rules */

  await check("marking a day as leave keeps its shift, and putting it back returns it", async () => {
    const shift = { date: "2026-06-08", day: "Mon", category: "SITE", kind: "place", site: "Elm St", startTime: "07:00", endTime: "15:00" };
    const off = markOnLeave(shift);
    assert.equal(off.category, "Holiday");
    assert.equal(off.site, undefined);
    assert.deepEqual(putShiftBack(off, {}), shift);
    assert.deepEqual(putShiftBack(markOnLeave(off), {}), shift, "marking it twice loses nothing");
  });

  await check("half days and days already off are not changes; two halves are a day", async () => {
    const schedule = [
      { date: "2026-06-08", category: "OFFICE" },
      { date: "2026-06-09", category: "OFF" },
      { date: "2026-06-10", category: "OFFICE" },
    ];
    const half = (date, halfDayType) => ({
      employeeId: "a", leaveStatus: "Approved", isHalfDay: true, halfDayType, leaveDates: [new Date(date)],
    });
    const leave = summariseLeave([
      half("2026-06-08", "First Half"),
      { employeeId: "a", leaveStatus: "Approved", leaveDates: [new Date("2026-06-09")] },
      half("2026-06-10", "First Half"),
      half("2026-06-10", "Second Half"),
    ]).get("a");
    assert.deepEqual(leave.half, [{ date: "2026-06-08", half: "First Half" }]);
    assert.deepEqual(leaveChanges(schedule, leave, {}).map((c) => c.date), ["2026-06-10"]);
  });

  /* ----------------------------------------------- approve, then roll back */

  await saveRota(0, [row(sam, 0), row(kim, 0)]);
  await saveRota(1, [row(sam, 1, { 1: { startTime: "10:00", endTime: "18:30" } }), row(kim, 1)]);
  let request;

  await check("pending leave changes nothing on the rota", async () => {
    // Friday of one week to Tuesday of the next.
    request = await book(sam, [day(4), day(0, 1), day(1, 1)]);
    assert.deepEqual(await waiting(sam, request.leaveDates), []);
  });

  await check("once approved, both weeks it touches are offered", async () => {
    const res = await decide(approver, request._id, "Approved");
    assert.equal(res.success, true, res.message);
    const updates = await waiting(sam, request.leaveDates);
    assert.deepEqual(updates.map((u) => u.changes.map((c) => c.date)), [[day(4)], [day(0, 1), day(1, 1)]]);
    assert.ok(updates.every((u) => u.employeeId === sam._id && u.changes.every((c) => c.action === "leave")));
  });

  await check("somebody who runs leave but not the rota is not offered it, and cannot do it", async () => {
    const offered = await as(approver, () =>
      getRotaLeaveChanges({ employeeId: sam._id, dates: request.leaveDates }),
    );
    assert.equal(offered.success, false);
    const updates = await waiting(sam, request.leaveDates);
    assert.equal((await apply(updates, approver)).success, false);
    assert.equal((await apply(updates, sam)).success, false);
    assert.equal(dayOf(await rotaOf(0), sam, 4).category, "OFFICE");
  });

  await check("the rota page shows it as waiting", async () => {
    const res = await as(boss, () => getRotaLeaveChanges());
    assert.equal(JSON.parse(res.data).length, 2);
    const list = JSON.parse((await as(boss, () => getWeeklyRotaForSuperAdmin({}))).data);
    const shown = list
      .find((r) => key(r.weekStartDate) === day(0))
      .attendanceData.find((r) => r.employeeId === sam._id);
    assert.ok(shown.approvedLeaveDates.includes(day(4)));
  });

  await check("THE POINT: one step puts it on both rotas, and touches nothing else", async () => {
    const before = await rotaOf(0);
    const res = await apply(await waiting(sam, request.leaveDates));
    assert.equal(res.success, true, res.message);
    assert.match(res.message, /3 days/);
    const [first, second] = [await rotaOf(0), await rotaOf(1)];
    assert.equal(dayOf(first, sam, 4).category, "Holiday");
    assert.equal(dayOf(second, sam, 0).category, "Holiday");
    assert.equal(dayOf(second, sam, 1).category, "Holiday");
    assert.deepEqual(dayOf(first, sam, 3), dayOf(before, sam, 3));
    assert.deepEqual(first.attendanceData[1], before.attendanceData[1], "Kim's week changed");
    assert.deepEqual(await waiting(sam, request.leaveDates), []);
  });

  await check("it is a new version, saying who and why but not what kind of leave", async () => {
    const rota = await rotaOf(0);
    assert.equal(rota.version, 2);
    const version = await inTenant(() => RotaVersion.findOne({ rotaId: rota._id, version: 2 }).lean());
    assert.equal(version.changedByName, "Boss");
    assert.match(version.reason, /Sam on approved leave/);
    assert.doesNotMatch(version.reason, /Annual/);
  });

  await check("doing it twice changes nothing more", async () => {
    const rota = await rotaOf(0);
    const res = await apply([{ rotaId: String(rota._id), employeeId: sam._id, dates: [day(4)] }]);
    assert.equal(res.success, false);
    assert.equal((await rotaOf(0)).version, 2);
  });

  await check("AND BACK: rolling the leave back returns the very same shifts", async () => {
    const rolled = await as(boss, () =>
      rollbackLeaveRequest({ leaveId: String(request._id), reason: "Plans changed" }),
    );
    assert.equal(rolled.success, true, rolled.message);
    const updates = await waiting(sam, request.leaveDates);
    assert.ok(updates.flatMap((u) => u.changes).every((c) => c.action === "restore" && !c.guessed));
    const res = await apply(updates);
    assert.equal(res.success, true, res.message);
    const tuesday = dayOf(await rotaOf(1), sam, 1);
    assert.equal(tuesday.category, "OFFICE");
    assert.equal(tuesday.startTime, "10:00");
    assert.equal(tuesday.endTime, "18:30");
    assert.equal(tuesday.beforeLeave, undefined);
  });

  /* ------------------------------------------------- the awkward versions */

  await check("a rota made after the approval has no shift to return, and says it is a guess", async () => {
    const leave = await book(kim, [day(2, 2)]);
    await decide(boss, leave._id, "Approved");
    // What the "Add Weekly Rota" popup fills in for a new week.
    const res = await as(boss, () => attendance.getOfficeEmployeeAttendanceWithLeave({ date: day(0, 2) }));
    const fresh = JSON.parse(res.data);
    assert.equal(fresh.weekId, null);
    const kims = fresh.attendanceData.find((r) => r.employeeId === kim._id);
    assert.equal(kims.schedule[2].category, "Holiday");
    const saved = await saveRota(2, fresh.attendanceData);
    assert.equal(saved.success, true, saved.message);

    await as(boss, () => rollbackLeaveRequest({ leaveId: String(leave._id), reason: "Not needed" }));
    const [update] = await waiting(kim, [day(2, 2)]);
    assert.equal(update.changes[0].guessed, true);
    assert.equal(update.changes[0].to.category, "OFFICE");
    assert.equal((await apply([update])).success, true);
    assert.equal(dayOf(await rotaOf(2), kim, 2).startTime, "09:00");
  });

  await check("a half day is a badge: the shift stays, on a new rota and a saved one", async () => {
    const res = await as(boss, () =>
      adminEmployeeLeaveRequest({
        employeeId: kim._id, leaveType: "Annual Leave", dayLength: "First Half", leaveDates: [day(3, 1), day(3, 3)],
      }),
    );
    assert.equal(res.success, true, res.message);
    assert.deepEqual(await waiting(kim, [day(3, 1)]), []);
    const fresh = JSON.parse(
      (await as(boss, () => attendance.getOfficeEmployeeAttendanceWithLeave({ date: day(0, 3) }))).data,
    );
    const kims = fresh.attendanceData.find((r) => r.employeeId === kim._id);
    assert.equal(kims.schedule[3].category, "OFFICE");
    assert.deepEqual(kims.halfDayLeave, [{ date: day(3, 3), half: "First Half" }]);
  });

  await check("leave an admin adds is offered too, and a day changed by hand since is left alone", async () => {
    const res = await as(boss, () =>
      adminEmployeeLeaveRequest({ employeeId: kim._id, leaveType: "Annual Leave", dayLength: "full", leaveDates: [day(0), day(1)] }),
    );
    assert.equal(res.success, true, res.message);
    const updates = await waiting(kim, [day(0), day(1)]);
    assert.equal(updates[0].changes.length, 2);
    // Only one of the two days ticked.
    assert.equal((await apply([{ ...updates[0], dates: [day(0)] }])).success, true);
    assert.equal(dayOf(await rotaOf(0), kim, 0).category, "Holiday");
    assert.equal(dayOf(await rotaOf(0), kim, 1).category, "OFFICE");

    // Somebody then puts Kim to work that Monday by hand.
    const rota = await rotaOf(0);
    const rows = JSON.parse(JSON.stringify(rota.attendanceData));
    Object.assign(rows.find((r) => r.employeeId === kim._id).schedule[0], {
      category: "OFFICE", startTime: "12:00", endTime: "14:00",
    });
    const saved = await saveRota(0, rows, String(rota._id), "Kim agreed to come in", rota.version);
    assert.equal(saved.success, true, saved.message);
    assert.equal(dayOf(await rotaOf(0), kim, 0).beforeLeave, undefined);

    const leave = await requestOn(kim, day(0), "Approved");
    await as(boss, () => rollbackLeaveRequest({ leaveId: String(leave._id), reason: "Worked it" }));
    assert.deepEqual(await waiting(kim, [day(0), day(1)]), []);
    assert.equal(dayOf(await rotaOf(0), kim, 0).startTime, "12:00");
  });

  /* ------------------------------------------------------- saving the rota */

  await check("an older copy of the week cannot be saved over a newer one", async () => {
    const rota = await rotaOf(0);
    const rows = JSON.parse(JSON.stringify(rota.attendanceData));
    const stale = await saveRota(0, rows, String(rota._id), "Old screen", rota.version - 1);
    assert.equal(stale.success, false);
    assert.match(stale.message, /changed by somebody else/);
    assert.equal((await rotaOf(0)).version, rota.version);
  });

  await check("two saves at once: one wins, the other is told", async () => {
    const rota = await rotaOf(0);
    const rows = JSON.parse(JSON.stringify(rota.attendanceData));
    // One session for both: actAs is a single global, cleared by whichever ends first.
    const both = await as(boss, () =>
      Promise.all(
        ["A", "B"].map((why) => handleWeeklyRotaWithStatus(rows, day(0), String(rota._id), why, rota.version)),
      ),
    );
    assert.deepEqual(both.map((r) => r.success).sort(), [false, true]);
    assert.match(both.find((r) => !r.success).message, /changed by somebody else/);
    assert.equal((await rotaOf(0)).version, rota.version + 1);
  });

  await check("saving an old week keeps somebody who has since left", async () => {
    await inTenant(() => OfficeEmploye.updateOne({ _id: kim._id }, { $set: { isShowenInWeeklyTimesheet: false } }));
    const popup = JSON.parse(
      (await as(boss, () => attendance.getOfficeEmployeeAttendanceWithLeave({ date: day(0) }))).data,
    );
    assert.ok(popup.attendanceData.some((r) => r.employeeId === kim._id), "missing from the popup");
    // And even a form that leaves them out does not remove them.
    const without = popup.attendanceData.filter((r) => r.employeeId !== kim._id);
    const saved = await saveRota(0, without, popup.weekId, "Tidy", popup.version);
    assert.equal(saved.success, true, saved.message);
    assert.ok((await rotaOf(0)).attendanceData.some((r) => String(r.employeeId) === kim._id));
    await inTenant(() => OfficeEmploye.updateOne({ _id: kim._id }, { $set: { isShowenInWeeklyTimesheet: true } }));
  });

  /* ------------------------------------------------- who may do what, when */

  await check("an ordinary employee cannot approve leave, save a rota or read everybody's", async () => {
    const own = await book(sam, [day(2, 2)]);
    assert.equal((await decide(sam, own._id, "Approved")).success, false);
    assert.equal((await requestOn(sam, day(2, 2))).leaveStatus, "Pending");
    const rota = await rotaOf(0);
    for (const call of [
      () => handleWeeklyRotaWithStatus([], day(0), String(rota._id), "Mine now"),
      () => attendance.getOfficeEmployeeAttendanceWithLeave({ date: day(0) }),
      () => attendance.getOfficeEmployeeAttendance({ date: day(0) }),
      () => attendance.getAllOfficeEmployee(),
      () => getLastWeekRotaForEmployee({ employeeId: kim._id }),
      () => getRotaLeaveChanges(),
    ]) {
      const res = await as(sam, call);
      assert.equal(res.success, false, String(call));
      assert.equal(res.data, undefined);
    }
    assert.equal(rotaActions.handleWeeklyRota, undefined);
    assert.equal(rotaActions.handleWeekApproveStatus, undefined);
  });

  await check("an employee's own list does not carry colleagues' leave; an approver's does", async () => {
    await book(kim, [day(2, 2)]);
    const list = (user, extra = {}) =>
      as(user, async () => JSON.parse((await getLeaveRequestDataAdmin({ leaveYear, limit: 100, ...extra })).data));
    const mine = await list(sam);
    assert.ok(mine.length);
    assert.ok(mine.every((r) => r.employeeId === sam._id && !r.overlappingRequests));
    const theirs = await list(approver, { employeeId: sam._id, leaveStatus: "Pending" });
    assert.equal(theirs[0].overlappingRequests[0].employeeName, "Kim");
  });

  await check("a withdrawn request cannot be approved from an old screen", async () => {
    const before = await balance(sam);
    const leave = await book(sam, [day(3, 2)]);
    await as(sam, () => rejectPastLeaveRequest(String(leave._id), "Cancelled"));
    const res = await decide(boss, leave._id, "Approved");
    assert.equal(res.success, false);
    assert.match(res.message, /already cancelled/);
    // Nor rejected, which would hand the days back a second time.
    assert.equal((await decide(boss, leave._id, "Rejected")).success, false);
    assert.equal((await balance(sam)).remaining, before.remaining);
  });

  await check("a reject that fails says so, and one that works returns the days", async () => {
    const before = await balance(sam);
    const leave = await book(sam, [day(4, 2)]);
    const rejected = await decide(boss, leave._id, "Rejected");
    assert.equal(rejected.success, true, rejected.message);
    assert.equal((await balance(sam)).remaining, before.remaining);

    const approved = await book(sam, [day(4, 2)]);
    await decide(boss, approved._id, "Approved");
    const res = await decide(boss, approved._id, "Rejected");
    assert.equal(res.success, false);
    assert.equal((await requestOn(sam, day(4, 2))).leaveStatus, "Approved");
  });

  /* --------------------------------------------------------------- booking */

  await check("a booking that fails half way takes nothing off the balance", async () => {
    const before = await balance(sam);
    const original = LeaveRequest.insertMany;
    LeaveRequest.insertMany = async () => {
      throw new Error("the database went away");
    };
    try {
      const res = await as(sam, () =>
        storeEmployeeLeaveData({ leaveType: "Annual Leave", dayLength: "full", leaveDates: [day(1, 3)] }),
      );
      assert.equal(res.success, false);
    } finally {
      LeaveRequest.insertMany = original;
    }
    assert.deepEqual(await balance(sam), before);
  });

  await check("the same booking sent twice at once is charged once", async () => {
    const before = await balance(sam);
    const send = () =>
      storeEmployeeLeaveData({ leaveType: "Annual Leave", dayLength: "full", leaveDates: [day(2, 3)] });
    const both = await as(sam, () => Promise.all([send(), send()]));
    assert.deepEqual(both.map((r) => r.success).sort(), [false, true]);
    assert.doesNotMatch(both.find((r) => !r.success).message, /write ?conflict/i);
    assert.equal((await balance(sam)).remaining, before.remaining - 1);
  });

  await check("days the balance cannot cover are booked unpaid, and it says how many", async () => {
    await inTenant(() =>
      CommonLeave.updateOne(
        { employeeId: kim._id, leaveYear, "leaveData.leaveType": "Annual Leave" },
        { $set: { "leaveData.$.remaining": 2 } },
      ),
    );
    const res = await as(boss, () =>
      adminEmployeeLeaveRequest({
        employeeId: kim._id, leaveType: "Annual Leave", dayLength: "full",
        leaveDates: [0, 1, 2, 4].map((n) => day(n, 3)),
      }),
    );
    assert.equal(res.success, true, res.message);
    assert.match(res.warning, /2 of the 4 days booked as unpaid leave/);
    const enough = await as(sam, () =>
      storeEmployeeLeaveData({ leaveType: "Annual Leave", dayLength: "full", leaveDates: [day(4, 3)] }),
    );
    assert.equal(enough.success, true, enough.message);
    assert.equal(enough.warning, undefined);
  });

  /* ------------------------------------------- dates, years and records */

  await check("a request whose first day has gone by can still be decided, and its days come back", async () => {
    const before = await balance(sam);
    const late = async () => {
      const leave = await book(sam, [day(0, 3)]);
      const past = new Date(today.getTime() - 3 * DAY);
      await inTenant(() =>
        LeaveRequest.updateOne(
          { _id: leave._id },
          { $set: { leaveDates: [past], leaveStartDate: past, leaveEndDate: past } },
        ),
      );
      return leave._id;
    };
    const stored = (id) => inTenant(() => LeaveRequest.findById(id).lean());

    const refused = await late();
    const rejected = await decide(boss, refused, "Rejected");
    assert.equal(rejected.success, true, rejected.message);
    assert.equal((await balance(sam)).remaining, before.remaining);
    assert.equal(String((await stored(refused)).rejectBy), boss._id, "who rejected it was not kept");

    const expired = await late();
    const res = await as(boss, () => rejectPastLeaveRequest(String(expired), "Expired"));
    assert.equal(res.success, true, res.message);
    assert.equal((await stored(expired)).leaveStatus, "Expired");
    assert.equal(String((await stored(expired)).rejectBy), boss._id);
    assert.equal((await balance(sam)).remaining, before.remaining);

    const granted = await late();
    assert.equal((await decide(boss, granted, "Approved")).success, true);
    assert.equal((await balance(sam)).remaining, before.remaining - 1);
  });

  await check("a rota is stamped with when it was submitted, not when the server started", async () => {
    const rota = await rotaOf(2);
    assert.ok(Math.abs(rota.submitDate - rota.createdAt) < 1000, `${rota.submitDate} / ${rota.createdAt}`);
  });

  await check("Auto Fill copies the week before the one being filled in", async () => {
    const copiedFrom = async (w) => {
      const res = await as(boss, () => getLastWeekRotaForEmployee({ employeeId: sam._id, date: day(0, w) }));
      return res.success ? key(JSON.parse(res.data).weekStartDate) : null;
    };
    assert.equal(await copiedFrom(2), day(0, 1));
    assert.equal(await copiedFrom(1), day(0, 0));
    assert.equal(await copiedFrom(0), null);
  });

  await check("the rota list can be asked for one week", async () => {
    const res = await as(boss, () => getWeeklyRotaForSuperAdmin({ date: day(0, 1) }));
    assert.equal(res.success, true, res.message);
    assert.equal(res.totalCount, 1);
    const tuesday = await as(boss, () => getWeeklyRotaForSuperAdmin({ date: day(1, 1) }));
    assert.equal(tuesday.success, false);
  });

  // Last: it changes the company's leave year under everything above.
  await check("leave added for somebody goes to the company's own leave year, not April's", async () => {
    await inTenant(() => LeaveSetting.updateMany({}, { $set: { leaveYearStartMonth: 9 } }));
    const jo = await hire("Jo");
    // June 2026 is in the year that began in September 2025.
    await inTenant(() =>
      CommonLeave.create({
        employeeId: jo._id,
        leaveYear: "2025-26",
        leaveData: [
          { leaveType: "Annual Leave", total: 28, used: 0, remaining: 28 },
          { leaveType: "Unpaid Leave", total: 0, used: 0, remaining: 0 },
        ],
      }),
    );
    const res = await as(boss, () =>
      adminEmployeeLeaveRequest({
        employeeId: jo._id, leaveType: "Annual Leave", dayLength: "full", leaveDates: ["2026-06-03"],
      }),
    );
    assert.equal(res.success, true, res.message);
    assert.equal((await requestOn(jo, "2026-06-03")).leaveYear, "2025-26");
  });

  /* ---------------------------------------------------------------------- */

  const oid = company._id;
  for (const Model of [
    OfficeEmploye, LeaveCategory, LeaveSetting, CommonLeave, LeaveRequest, RoleType, RoleBased, Rota, RotaVersion, Category,
  ]) {
    await Model.collection.deleteMany({ tenantId: oid });
  }
  await Company.collection.deleteMany({ _id: oid });
  await mongoose.disconnect();

  const failed = results.filter(([s]) => s === "FAIL");
  for (const [status, name] of results) console.log(`${status === "pass" ? "ok  " : "FAIL"} ${name}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
