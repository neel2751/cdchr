import React from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../ui/table";
import { addDays, format, startOfWeek } from "date-fns";
import Shimmer from "../tableStatus/tableLoader";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Button } from "../ui/button";
import { useSubmitMutation } from "@/hooks/use-mutate";
import { useFetchSelectQuery } from "@/hooks/use-query";
import { useBankHolidayRule } from "@/lib/holiday";
import {
  getSelectAttendanceCategory,
  getSelectProjects,
} from "@/server/selectServer/selectServer";
import {
  getLastWeekRotaForEmployee,
  handleWeeklyRotaWithStatus,
} from "@/server/weeklyRotaServer/weeklyRotaServer";
import { Badge } from "../ui/badge";
import { toast } from "sonner";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Label } from "../ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { useTerms } from "@/app/admin/providers";
import { entryKind } from "@/lib/rotaCategories";
import { markOnLeave, ON_LEAVE, putShiftBack } from "@/lib/rotaLeave";
import { useRefreshRotas } from "@/components/rotaLeave/useRotaLeave";

const WeekRotaTable = ({
  currentWeek,
  schedules,
  setSchedules,
  memoizedSchedules,
  isLoading,
  queryKey,
  handleOnClose = () => {},
  // Told the new version number after a save, by a screen that stays open.
  onSaved = () => {},
}) => {
  const refreshRotas = useRefreshRotas();
  const { data: categories = [] } = useFetchSelectQuery({
    fetchFn: getSelectAttendanceCategory,
    queryKey: ["selectCategories"],
  });

  const { data: siteProjects = [] } = useFetchSelectQuery({
    fetchFn: getSelectProjects,
    queryKey: ["selectProjects"],
  });
  const { t } = useTerms();

  // What each choice means comes from the category's rule
  // (lib/rotaCategories.js), not from what it is called: "off" has no hours,
  // "place" needs a site / branch / class.
  const categoryFor = (value) => categories.find((c) => c.value === value);
  const kindOf = (value) => categoryFor(value)?.kind || entryKind({ category: value });
  // The day off, and the everyday working choice, for filling a week in.
  const offValue = categories.find((c) => c.kind === "off")?.value || "OFF";
  const workCategory =
    categories.find((c) => c.kind === "work") || categories.find((c) => c.kind === "place");
  const workValue = workCategory?.value || "OFFICE";
  const hoursFor = (value, fallback = ["09:00", "17:00"]) => {
    const c = categoryFor(value);
    return c?.startTime && c?.endTime ? [c.startTime, c.endTime] : fallback;
  };

  // When editing an already-submitted rota we require a documented reason for
  // the change (UK data-accuracy). These drive that confirmation dialog.
  const [reasonOpen, setReasonOpen] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [pendingSchedules, setPendingSchedules] = React.useState(null);

  const { isClosedDay } = useBankHolidayRule();

  const WEEK_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  /** The calendar date a weekday label falls on in the week being edited. */
  const dateFor = (day) =>
    format(addDays(currentWeek, WEEK_DAYS.indexOf(day)), "yyyy-MM-dd");

  /**
   * Days nobody is rostered onto: Sunday always, and a bank holiday when the
   * company closes for it.
   *
   * Kept as one predicate so the two autofill branches and the edit guard
   * cannot disagree about which days are off — which is exactly how Sunday
   * ended up handled three slightly different ways.
   */
  const nonWorking = (day, date) => day === "Sun" || isClosedDay(date);

  /** The everyday shift, for a day with nothing to copy. */
  const everydayShift = {
    category: workValue,
    startTime: hoursFor(workValue)[0],
    endTime: hoursFor(workValue)[1],
  };

  /** Is this person on approved leave all that day? */
  const onLeave = (schedule, date) => schedule.approvedLeaveDates?.includes(date);

  const findMostCommonCategory = (schedule = []) => {
    const frequency = schedule.reduce((acc, dayEntry) => {
      const category = dayEntry?.category;
      if (category) {
        acc[category] = (acc[category] || 0) + 1;
      }
      return acc;
    }, {});

    return Object.keys(frequency).reduce(
      (a, b) => (frequency[a] > frequency[b] ? a : b),
      "OFFICE" // default fallback if no category found
    );
  };

  const handleScheduleChange = (employeeId, day, field, value, date) => {
    if (day === "Sun") return; // Skip Sunday as it should always be OFF
    // A bank holiday the company closes for is not a day anyone is rostered
    // on, so it is locked the same way Sunday is. Companies that work bank
    // holidays are unaffected — isClosedDay is false for them.
    if (isClosedDay(date)) return;
    setSchedules((prevSchedules) =>
      prevSchedules.map((schedule) => {
        if (schedule.employeeId === employeeId) {
          const existingDayIndex = schedule.schedule.findIndex(
            (daySchedule) => daySchedule.date === date
          );

          let updatedScheduleArray = [...schedule.schedule];

          // Choosing a category brings its rule with it: a day off loses its
          // hours and place, and a category with set hours fills them in.
          // The shift kept from before leave goes too: this day has been
          // decided by hand.
          const categoryChange = (entry) => {
            if (field !== "category") return {};
            const kind = kindOf(value);
            if (kind === "off")
              return { kind, startTime: "00:00", endTime: "00:00", site: undefined, beforeLeave: undefined };
            const c = categoryFor(value);
            const hours =
              c?.startTime && c?.endTime
                ? { startTime: c.startTime, endTime: c.endTime }
                : entry?.startTime && entry.startTime !== "00:00"
                  ? {}
                  : { startTime: "09:00", endTime: "17:00" };
            return { kind, ...hours, beforeLeave: undefined, ...(kind === "place" ? {} : { site: undefined }) };
          };

          if (existingDayIndex !== -1) {
            // If day exists, update the field
            const current = updatedScheduleArray[existingDayIndex];
            updatedScheduleArray[existingDayIndex] = {
              ...current,
              date,
              day,
              [field]: value,
              ...categoryChange(current),
            };
          } else {
            // If day is missing, add it
            const [start, end] = hoursFor(workValue);
            updatedScheduleArray.push({
              [field]: value,
              date,
              day,
              category: field === "category" ? value : workValue,
              startTime: field === "startTime" ? value : start,
              endTime: field === "endTime" ? value : end,
              ...categoryChange(null),
            });
          }

          return {
            ...schedule,
            schedule: updatedScheduleArray,
          };
        }

        return schedule;
      })
    );
  };

  const autoFillSchedule = async (employeeId) => {
    // we have to call the data from the previous week to get the most common category
    const response = await getLastWeekRotaForEmployee({
      employeeId,
      date: format(currentWeek, "yyyy-MM-dd"),
    });
    const data = JSON.parse(response?.data || "{}");

    const parsedData = data?.attendanceData?.[0]?.schedule || [];
    if (parsedData.length) {
      setSchedules((prevSchedules) =>
        prevSchedules.map((schedule) => {
          if (schedule.employeeId === employeeId) {
            return {
              ...schedule,
              schedule: parsedData.map((entry) => {
                const date = dateFor(entry.day);
                // Sunday and any observed bank holiday are always OFF.
                // Copying last week forward would otherwise roster people onto
                // a day the office is shut.
                if (nonWorking(entry.day, date)) {
                  return {
                    day: entry.day,
                    date,
                    category: offValue,
                    startTime: "00:00",
                    endTime: "00:00",
                  };
                }
                // Leave belongs to the week it was booked for: last week's is
                // not copied — the shift under it is — and this week's stays.
                const shift =
                  entry.category === ON_LEAVE
                    ? putShiftBack({ ...entry, date }, everydayShift)
                    : { ...entry, date };
                return onLeave(schedule, date) && kindOf(shift.category) !== "off"
                  ? markOnLeave(shift)
                  : shift;
              }),
            };
          }
          return schedule;
        })
      );
      return;
    } else {
      setSchedules((prevSchedules) =>
        prevSchedules.map((schedule) => {
          if (schedule.employeeId !== employeeId) return schedule;

          // Convert the schedule array to a map for easier access by day
          const scheduleMap = new Map(
            schedule.schedule.map((entry) => [entry.day, entry])
          );

          // const mostCommonCategory = findMostCommonCategory(schedule.schedule);
          const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

          const updatedSchedule = days.map((day) => {
            const existingDay = scheduleMap.get(day);

            // Sunday, and any bank holiday the company closes for, are always
            // OFF rather than filled with a default shift.
            if (nonWorking(day, dateFor(day))) {
              return {
                day,
                category: offValue,
                startTime: "00:00",
                endTime: "00:00",
                date: format(
                  addDays(currentWeek, days.indexOf(day)),
                  "yyyy-MM-dd"
                ),
              };
            }

            // If the day already exists and is OFF or HOLIDAY, return as is
            if (
              kindOf(existingDay?.category) === "off" ||
              existingDay?.category === "Holiday"
            ) {
              return existingDay;
            }

            // Otherwise, create a new entry with default values — as the
            // shift under their leave, when they are off that day.
            const filled = {
              ...existingDay,
              day,
              date: dateFor(day),
              category: workValue,
              startTime: hoursFor(workValue, ["09:00", "18:00"])[0],
              endTime: hoursFor(workValue, ["09:00", "18:00"])[1],
            };
            return onLeave(schedule, dateFor(day)) ? markOnLeave(filled) : filled;
          });

          return {
            ...schedule,
            schedule: updatedSchedule,
          };
        })
      );
    }
  };

  const { mutate: handleSubmit, isPending } = useSubmitMutation({
    mutationFn: async (payload) => {
      const response = await handleWeeklyRotaWithStatus(
        payload?.data,
        format(currentWeek, "yyyy-MM-dd"),
        memoizedSchedules?.weekId,
        payload?.reason,
        memoizedSchedules?.version
      );
      if (response?.success) {
        onSaved(response.version);
        // The list and the "Add Weekly Rota" popup show the same weeks.
        refreshRotas();
      }
      return response;
    },
    invalidateKey: queryKey,
    onSuccessMessage: () =>
      memoizedSchedules?.weekId
        ? "Weekly Rota Updated"
        : "Weekly Rota Submited",
    onClose: () => {
      setReasonOpen(false);
      setReason("");
      setPendingSchedules(null);
      handleOnClose();
    },
  });

  // Editing an existing week → ask for a reason first; first-time submit goes
  // straight through.
  const finalizeSubmit = (validatedSchedules) => {
    if (memoizedSchedules?.weekId) {
      setPendingSchedules(validatedSchedules);
      setReasonOpen(true);
    } else {
      handleSubmit({ data: validatedSchedules });
    }
  };

  const confirmReasonAndSubmit = () => {
    if (!reason.trim()) {
      toast.warning("Please enter a reason for changing this rota");
      return;
    }
    handleSubmit({ data: pendingSchedules, reason: reason.trim() });
  };

  const submitSchedules = () => {
    if (!schedules.length) {
      toast.warning("No schedules to submit");
      return;
    }

    let hasErrors = false;

    const updatedSchedules = schedules.map((schedule) => {
      const missingDays = [];

      schedule.schedule.forEach((entry) => {
        const { date, category, startTime, endTime, site, day } = entry;

        if (day === "Sun" || category === "Holiday") return;

        if (!category) {
          missingDays.push(`${date} (missing category)`);
          return;
        }

        if (kindOf(category) === "place" && !site) {
          missingDays.push(`${date} (missing ${t("site").toLowerCase()})`);
          return;
        }

        if (kindOf(category) !== "off") {
          if (!startTime || !endTime) {
            missingDays.push(`${date} (missing time)`);
            return;
          }

          if (startTime >= endTime) {
            missingDays.push(`${date} (invalid time range)`);
          }
        }
      });

      if (missingDays.length > 0) hasErrors = true;

      return {
        ...schedule,
        hasError: missingDays.length > 0,
        missingDays,
      };
    });

    setSchedules(updatedSchedules);

    if (hasErrors) {
      const errorMessage = updatedSchedules
        .filter((s) => s.hasError)
        .map(
          (s) =>
            `Employee: ${s.employeeName}\nMissing/Invalid: ${s.missingDays.join(
              ", "
            )}`
        )
        .join("\n\n");

      toast.error("Some schedules have issues. Please fix and try again.");
      console.warn("Validation Errors:\n", errorMessage);
      return;
    }

    // Success: Update status and submit
    setSchedules((prev) =>
      prev.map((schedule) => ({ ...schedule, status: "Submitted" }))
    );
    finalizeSubmit(updatedSchedules);
  };

  // Generate current week's dates with day labels
  const weekDates = Array.from({ length: 7 }, (_, i) => {
    const start = startOfWeek(currentWeek, { weekStartsOn: 1 }); // Week starts Monday
    const date = addDays(start, i);
    return {
      date: format(date, "yyyy-MM-dd"),
      dayLabel: format(date, "EEE"), // e.g., "Mon", "Tue"
    };
  });

  return (
    <>
      <div className="space-x-2 my-2 ms-2">
        <span className="text-neutral-500 text-xs font-medium">
          Categories:
        </span>
        {categories?.map((item, index) => (
          <Badge
            variant={"outline"}
            className={"border-none p-0 text-neutral-600 font-medium"}
            key={index}
          >
            {item?.label}-({item?.value})
          </Badge>
        ))}
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Employee</TableHead>
            {[...Array(7)].map((_, i) => (
              <TableHead key={i}>
                {format(addDays(currentWeek, i), "EEE dd/MM")}
              </TableHead>
            ))}
            <TableHead>Actions</TableHead>
          </TableRow>
        </TableHeader>
        {isLoading ? (
          <Shimmer length={9} />
        ) : (
          <TableBody>
            {schedules &&
              schedules?.map((schedule) => (
                <TableRow
                  key={schedule?.employeeId}
                  style={{
                    border: schedule?.hasError ? "1px solid red" : "none",
                  }}
                >
                  <TableCell>{schedule?.employeeName}</TableCell>

                  {weekDates?.map(({ dayLabel, date }) => {
                    // Find the schedule for the current day
                    const daySchedule =
                      schedule.schedule.find((entry) => entry.date === date) ||
                      {};
                    const isHoliday = daySchedule.category === "Holiday";
                    const isPendingLeaveDay =
                      schedule.pendingLeaveDates?.includes(date);
                    // Approved, but the saved rota still has them working.
                    const isUnmarkedLeaveDay = !isHoliday && onLeave(schedule, date);
                    const halfDay = schedule.halfDayLeave?.find(
                      (leave) => leave.date === date
                    );
                    const isOff = kindOf(daySchedule.category) === "off";
                    // handleScheduleChange ignores these days, so they are not
                    // offered as something to change.
                    const isLocked = nonWorking(dayLabel, date);
                    const isOfficeSite =
                      kindOf(daySchedule.category) === "place";
                    // if (isHoliday) {
                    //   return (
                    //     <TableCell key={date}>
                    //       <Badge className={"w-full justify-center bg-red-600"}>
                    //         Holiday
                    //       </Badge>
                    //     </TableCell>
                    //   );
                    // }

                    return (
                      <TableCell key={date}>
                        {isPendingLeaveDay && (
                          <Badge
                            variant="outline"
                            className="border-none text-yellow-600 w-max flex items-center gap-1 mb-1"
                          >
                            Pending Leave
                          </Badge>
                        )}
                        {isUnmarkedLeaveDay && (
                          <Badge
                            variant="outline"
                            className="border-none text-red-600 w-max flex items-center gap-1 mb-1"
                          >
                            On approved leave
                          </Badge>
                        )}
                        {halfDay && (
                          <Badge
                            variant="outline"
                            className="border-none text-orange-600 w-max flex items-center gap-1 mb-1"
                          >
                            Half day off (
                            {halfDay.half === "Second Half" ? "afternoon" : "morning"})
                          </Badge>
                        )}
                        {isHoliday && (
                          <Badge
                            variant={"outline"}
                            className={
                              "border-none text-red-600 w-max flex items-center gap-1 mb-1"
                            }
                          >
                            Holiday
                          </Badge>
                        )}
                        <div className="space-y-2">
                          <Select
                            disabled={isLocked}
                            value={daySchedule.category || ""}
                            onValueChange={(value) =>
                              handleScheduleChange(
                                schedule.employeeId,
                                dayLabel,
                                "category",
                                value,
                                daySchedule.date
                              )
                            }
                          >
                            <SelectTrigger>
                              <SelectValue placeholder="Select" />
                            </SelectTrigger>
                            <SelectContent>
                              {categories.map((category) => (
                                <SelectItem
                                  key={category?.value}
                                  value={category?.value}
                                >
                                  {category?.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>

                          <Input
                            type="time"
                            disabled={isOff || isHoliday || isLocked}
                            value={
                              isOff ? "00:00" : daySchedule.startTime || ""
                            }
                            onChange={(e) =>
                              handleScheduleChange(
                                schedule?.employeeId,
                                dayLabel,
                                "startTime",
                                e.target.value,
                                daySchedule.date
                              )
                            }
                            className="max-w-max w-full"
                          />

                          <Input
                            type="time"
                            disabled={isOff || isHoliday || isLocked}
                            value={isOff ? "00:00" : daySchedule.endTime || ""}
                            onChange={(e) =>
                              handleScheduleChange(
                                schedule?.employeeId,
                                dayLabel,
                                "endTime",
                                e.target.value,
                                daySchedule.date
                              )
                            }
                            className="max-w-max w-full"
                          />

                          {isOfficeSite && (
                            <Select
                              disabled={isLocked}
                              value={daySchedule.site || ""}
                              onValueChange={(value) =>
                                handleScheduleChange(
                                  schedule.employeeId,
                                  dayLabel,
                                  "site",
                                  value,
                                  daySchedule.date
                                )
                              }
                            >
                              <SelectTrigger>
                                <SelectValue placeholder={`Select ${t("site")}`} />
                              </SelectTrigger>
                              <SelectContent>
                                {siteProjects?.map((site) => (
                                  <SelectItem
                                    key={site?.value}
                                    value={site?.label}
                                  >
                                    {site?.label}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          )}
                        </div>
                      </TableCell>
                    );
                  })}
                  <TableCell>
                    <Button
                      disabled={isPending || categories.length === 0}
                      type="button"
                      onClick={() => autoFillSchedule(schedule?.employeeId)}
                    >
                      {categories.length > 0 ? "Auto Fill" : "No Categories"}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        )}
      </Table>
      <div className="mt-4 flex gap-4">
        <Button
          disabled={isLoading || isPending || categories.length === 0}
          onClick={submitSchedules}
        >
          {memoizedSchedules?.weekId ? "Update Schedules" : "Submit Schedules"}
        </Button>
        {/* {memoizedSchedules.role ||
          (memoizedSchedules?.approvedStatus === "Pending" && (
            <Button onClick={handleEmailReminder} size="icon">
              <Bell />
            </Button>
          ))} */}
      </div>

      <Dialog
        open={reasonOpen}
        onOpenChange={(open) => {
          if (!open) {
            setReasonOpen(false);
            setReason("");
            setPendingSchedules(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Reason for changing this rota</DialogTitle>
            <DialogDescription>
              This rota has already been submitted. For record-keeping, please
              explain why you are changing it. Your name, the time, and this
              reason are saved to the audit log and version history.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="rota-change-reason">Reason</Label>
            <Textarea
              id="rota-change-reason"
              placeholder="e.g. Corrected Tuesday site for John after manager request"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setReasonOpen(false);
                setReason("");
                setPendingSchedules(null);
              }}
              disabled={isPending}
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={confirmReasonAndSubmit}
              disabled={isPending || !reason.trim()}
            >
              Save changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

export default WeekRotaTable;
