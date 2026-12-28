import { expect, test } from "@playwright/test";
import mongoose from "mongoose";

import { ACCOUNTS, selectOption, signIn } from "./helpers";

/**
 * Leave and the weekly rota, through the screens.
 *
 * scripts/test-rota-leave.mjs proves the rules and the writes. This covers what
 * it cannot: that the question about the rota really opens. The buttons that
 * lead to it — approve, roll back — are removed from the row the moment its
 * status changes, so a question owned by one of them would vanish as it opened.
 *
 * Runs against the fixture database, never the real one — see
 * playwright.config.js. The leave and rotas are written here rather than in the
 * fixtures because they have to be in weeks still to come.
 */
const TEST_DB = "mongodb://127.0.0.1:27017/cdchr_dev?replicaSet=rs0";

const DAY = 24 * 60 * 60 * 1000;
const NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const key = (date) => new Date(date).toISOString().slice(0, 10);
const today = new Date(`${key(new Date())}T00:00:00.000Z`);
const monday = new Date(today.getTime() + (((8 - today.getUTCDay()) % 7) || 7) * DAY);
const dateOf = (n, week = 0) => new Date(monday.getTime() + (week * 7 + n) * DAY);
/** The April leave year a date is in, as the app names it. */
const leaveYearOf = (date) => {
  const start = date.getUTCFullYear() - (date.getUTCMonth() < 3 ? 1 : 0);
  return `${start}-${String(start + 1).slice(-2)}`;
};

let db;
let amy;
let alan;

const amysDay = async (n, week = 0) => {
  const rota = await db
    .collection("weeklyrotas")
    .findOne({ tenantId: amy.tenantId, weekStartDate: dateOf(0, week) });
  return rota?.attendanceData.find((row) => String(row.employeeId) === String(amy._id))
    ?.schedule[n];
};

const addLeave = (date, leaveStatus) =>
  db.collection("leaverequests").insertOne({
    tenantId: amy.tenantId,
    employeeId: amy._id,
    // The list opens on the current leave year.
    leaveYear: leaveYearOf(new Date()),
    leaveType: "Annual Leave",
    leaveStatus,
    leaveSubmitDate: new Date(),
    leaveDates: [date],
    leaveStartDate: date,
    leaveEndDate: date,
    leaveDays: 1,
    isPaid: true,
    isDeleted: false,
    isHalfDay: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  });

test.describe("leave and the weekly rota", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    await mongoose.connect(TEST_DB);
    db = mongoose.connection.db;
    amy = await db.collection("officeemployes").findOne({ email: "user@acme.test" });
    alan = await db.collection("officeemployes").findOne({ email: "admin@acme.test" });
    const tenantId = amy.tenantId;
    const now = new Date();

    for (const name of ["leaverequests", "commonleaves", "weeklyrotas", "weeklyrotaversions", "attendancecategories"]) {
      await db.collection(name).deleteMany({ tenantId });
    }
    await db.collection("officeemployes").updateMany(
      { tenantId },
      { $set: { isShowenInWeeklyTimesheet: true } },
    );
    await db.collection("attendancecategories").insertMany(
      [
        ["Office", "OFFICE", "work", "09:00", "17:00"],
        ["Off", "OFF", "off"],
      ].map(([name, value, kind, startTime, endTime], sortOrder) => ({
        tenantId, attendanceCategoryName: name, attendanceCategoryValue: value,
        kind, startTime, endTime, sortOrder, isActive: true, isDeleted: false, createdAt: now, updatedAt: now,
      })),
    );
    await db.collection("leavecategories").deleteMany({ tenantId });
    await db.collection("leavecategories").insertOne({
      tenantId, leaveType: "Annual Leave", total: 28, isActive: true, isDeleted: false, createdAt: now, updatedAt: now,
    });
    await db.collection("commonleaves").insertOne({
      tenantId,
      employeeId: amy._id,
      leaveYear: leaveYearOf(now),
      leaveData: [
        { leaveType: "Annual Leave", total: 28, used: 1, remaining: 27, isDelete: false },
        { leaveType: "Unpaid Leave", total: 0, used: 0, remaining: 0, isDelete: false },
      ],
      leaveHistory: [],
      createdAt: now,
      updatedAt: now,
    });
    const schedule = NAMES.map((day, i) => ({
      date: key(dateOf(i)),
      day,
      ...(i < 5
        ? { category: "OFFICE", kind: "work", label: "Office", startTime: "08:30", endTime: "16:45" }
        : { category: "OFF", kind: "off", label: "Off", startTime: "00:00", endTime: "00:00" }),
    }));
    await db.collection("weeklyrotas").insertOne({
      tenantId,
      weekStartDate: dateOf(0),
      attendanceData: [
        { employeeId: amy._id, employeeName: amy.name, schedule },
        { employeeId: alan._id, employeeName: alan.name, schedule },
      ],
      approvedStatus: "Approved", status: "Active", version: 1, isDeleted: false, createdAt: now, updatedAt: now,
    });
    await addLeave(dateOf(2), "Pending");
  });

  test.afterAll(() => mongoose.disconnect());

  test("approving leave offers the rota change, and one click makes it", async ({ page }) => {
    await signIn(page, ACCOUNTS.acmeSuper);
    await page.goto("/admin/leaveManagement/request");
    const row = page.locator("tr").filter({ hasText: amy.name }).first();
    await expect(row).toBeVisible({ timeout: 30_000 });

    await row.locator("svg.text-green-600").click();
    await page.getByRole("button", { name: "Approve", exact: true }).click();

    const dialog = page.getByRole("dialog", { name: "Update the weekly rota?" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Office (08:30–16:45)");
    await expect(dialog).toContainText("Holiday");
    // The row has moved on underneath, and the question is still there.
    await expect(page.locator("tr").filter({ hasText: "Approved" }).first()).toBeAttached();
    await expect(dialog).toBeVisible();

    await dialog.getByRole("button", { name: "Update rota (1 day)" }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await amysDay(2)).category).toBe("Holiday");
    expect((await amysDay(1)).category).toBe("OFFICE");
  });

  test("rolling it back offers the same shift again", async ({ page }) => {
    await signIn(page, ACCOUNTS.acmeSuper);
    await page.goto("/admin/leaveManagement/request");
    const row = page.locator("tr").filter({ hasText: amy.name }).first();
    await row.locator("button:has(svg.text-orange-600)").click();
    await page.locator("#reason").fill("Amy cancelled her holiday");
    await page.getByRole("button", { name: "Roll back", exact: true }).click();

    const dialog = page.getByRole("dialog", { name: "Update the weekly rota?" });
    await expect(dialog).toContainText("Put the shifts back?");
    await expect(dialog).toContainText("Office (08:30–16:45)");
    await dialog.getByRole("button", { name: /Update rota/ }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await amysDay(2)).startTime).toBe("08:30");
  });

  test("the rota page shows what is waiting, and can make the change", async ({ page }) => {
    await addLeave(dateOf(3), "Approved");
    await signIn(page, ACCOUNTS.acmeSuper);
    await page.goto("/admin/weeklyRota");
    await expect(page.getByText(/1 day for 1 person/)).toBeVisible({ timeout: 30_000 });

    await page.locator("svg.lucide-chevron-down").last().click();
    await expect(page.getByText("On approved leave")).toBeVisible();

    await page.getByRole("button", { name: "Review and update" }).click();
    const dialog = page.getByRole("dialog", { name: "Update the weekly rota?" });
    // Nothing ticked, nothing to do.
    await dialog.getByRole("checkbox").click();
    await expect(dialog.getByRole("button", { name: /Update rota/ })).toBeDisabled();
    await dialog.getByRole("checkbox").click();
    await dialog.getByRole("button", { name: "Update rota (1 day)" }).click();
    await expect(page.getByText(/1 day for 1 person/)).toBeHidden();
    await expect.poll(async () => (await amysDay(3)).category).toBe("Holiday");
  });

  test("Auto Fill leaves last week's leave behind and keeps this week's", async ({ page }) => {
    // Last week she was off on the Thursday; the week being made, the Tuesday.
    await addLeave(dateOf(1, 1), "Approved");
    await signIn(page, ACCOUNTS.acmeSuper);
    await page.goto("/admin/weeklyRota");
    await page.getByRole("button", { name: "Add Weekly Rota" }).click();
    const popup = page.getByRole("dialog");
    const next = popup.locator("button:has(svg.lucide-chevron-right)");
    const label = (date) =>
      `Week of: ${date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })}`;
    // From this week to the one after the saved one.
    for (let i = 0; i < 3 && !(await popup.getByText(label(dateOf(0, 1))).count()); i++) {
      await expect(next).toBeEnabled({ timeout: 20_000 });
      await next.click();
    }
    await expect(popup.getByText(label(dateOf(0, 1))).first()).toBeVisible();
    const row = popup.locator("tr").filter({ hasText: amy.name });
    await expect(row.getByText("Holiday")).toHaveCount(1);
    await row.getByRole("button", { name: "Auto Fill" }).click();
    await expect(row.locator('input[type="time"]').first()).toHaveValue("08:30");
    await expect(row.getByText("Holiday")).toHaveCount(1);

    await popup.getByRole("button", { name: "Submit Schedules" }).click();
    await expect.poll(async () => (await amysDay(1, 1))?.category).toBe("Holiday");
    const thursday = await amysDay(3, 1);
    expect(thursday.category).toBe("OFFICE");
    expect(thursday.startTime).toBe("08:30");
    expect((await amysDay(1, 1)).beforeLeave.startTime).toBe("08:30");
  });

  test("Sunday cannot be edited, since nobody can be put on it", async ({ page }) => {
    await signIn(page, ACCOUNTS.acmeSuper);
    await page.goto("/admin/weeklyRota");
    await page.locator("svg.lucide-chevron-down").last().click();
    const cells = page.locator("tr").filter({ hasText: amy.name }).locator("td");
    // The name, then Monday to Sunday.
    await expect(cells.nth(7).getByRole("combobox")).toBeDisabled();
    await expect(cells.nth(6).getByRole("combobox")).toBeEnabled();
  });

  test("a request starting today or earlier can be decided, and closing one is not an error", async ({ page }) => {
    const { insertedId: started } = await addLeave(new Date(today.getTime() - 2 * DAY), "Pending");
    await addLeave(today, "Pending");
    await signIn(page, ACCOUNTS.acmeSuper);
    await page.goto("/admin/leaveManagement/request?leaveStatus=Pending");

    const late = page.locator("tr").filter({ hasText: "Start date passed" });
    await expect(late).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator("tr svg.text-green-600")).toHaveCount(2);

    await late.locator("button:has(svg.text-rose-600)").click();
    await expect(page.getByText("Marked as expired")).toBeVisible();
    await expect(page.getByText(/is not a function/)).toHaveCount(0);
    await expect(late).toHaveCount(0);
    const stored = await db.collection("leaverequests").findOne({ _id: started });
    expect(stored.leaveStatus).toBe("Expired");
  });

  test("leave added for an employee appears in the list, and asks about the rota", async ({ page }) => {
    await signIn(page, ACCOUNTS.acmeSuper);
    await page.goto("/admin/leaveManagement/request");
    const rows = page.locator("tr").filter({ hasText: amy.name });
    await expect(rows.first()).toBeVisible({ timeout: 30_000 });
    const before = await rows.count();

    await page.getByRole("button", { name: "Add Employee Leave" }).click();
    const form = page.getByRole("dialog");
    await selectOption(page, form, "employeeId", new RegExp(amy.name));
    await selectOption(page, form, "leaveType", "Annual Leave");
    await form.getByRole("button", { name: "Select Date Range" }).click();
    const friday = dateOf(4);
    const month = friday.toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
    await page
      .getByRole("button", { name: new RegExp(`Friday, ${month} ${friday.getUTCDate()}(st|nd|rd|th),`) })
      .first()
      .click();
    await page.keyboard.press("Escape");
    await form.getByRole("button", { name: "Submit", exact: true }).click();

    const question = page.getByRole("dialog", { name: "Update the weekly rota?" });
    await expect(question).toContainText("Office (08:30–16:45)");
    await question.getByRole("button", { name: "Not now" }).click();
    await expect(rows).toHaveCount(before + 1);
  });
});
