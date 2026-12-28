"use client";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import WeekRotaTable from "@/components/weekRotaTable/weekRotaTable";
import { useFetchQuery } from "@/hooks/use-query";
import { isObjectEqual } from "@/lib/object";
import { getWeeklyRotaForSuperAdmin } from "@/server/weeklyRotaServer/weeklyRotaServer";
import { format, parseISO } from "date-fns";
import {
  CalendarClock,
  CalendarDays,
  CheckCheck,
  ChevronDown,
  Download,
  Loader2,
  User,
} from "lucide-react";
import React, { useState } from "react";
import { logCsvExport } from "@/server/auditServer/exportAudit";
import AddCategory from "./components/addCategory";
import RotaHistoryDialog from "./components/rotaHistoryDialog";
import { PaginationWithLinks } from "@/components/pagination/pagination";
import { AddWeeklyRota } from "./addRota";
import { Button } from "@/components/ui/button";
import { describeEntry } from "@/lib/rotaCategories";
import { RotaLeaveNotice } from "@/components/rotaLeave/rotaLeaveNotice";

const Rota = ({ searchParams }) => {
  const currentPage = parseInt(searchParams?.page || "1");
  const pagePerData = parseInt(searchParams?.pageSize || "10");
  const queryKey = ["weekRotaSuperAdmin", { currentPage, pagePerData }];
  const { data: queryData, isLoading } = useFetchQuery({
    params: {
      page: currentPage,
      pageSize: pagePerData,
    },
    queryKey,
    fetchFn: getWeeklyRotaForSuperAdmin,
  });

  const [isOpen, setIsOpen] = useState();
  const { newData, totalCount } = queryData || {};

  //   const memoizedSchedules = useMemo(() => newData, [newData]);
  const [schedules, setSchedules] = useState([]);
  // The version the open week was copied from. Not the list's own, which moves
  // on when the list refreshes and would pass an old copy off as a current one.
  const [openVersion, setOpenVersion] = useState();
  const closeWeek = () => {
    setIsOpen();
    setSchedules([]);
  };
  const handleOpen = (data) => {
    const isEqual = isObjectEqual(data?.attendanceData, schedules);
    if (isEqual) {
      closeWeek();
    } else {
      setIsOpen(data?.weekStartDate);
      setSchedules(data?.attendanceData);
      setOpenVersion(data?.version || 1);
    }
  };

  const generateScheduleCSV = (item) => {
    // 1. Header row: Name, then each day of the week
    const weekDates = item.attendanceData[0].schedule.map((s) => s.date);
    const headers = [
      "Name",
      ...weekDates.map(
        (date) =>
          // show both day on the top and date on the bottom
          format(new Date(date), "EEEE") +
          `(${format(new Date(date), "dd-MM-yyyy")})`
      ),
    ];

    // 2. Rows for each employee
    const rows = item?.attendanceData.map((employee) => {
      const row = [employee.employeeName];

      weekDates.forEach((date) => {
        const entry = employee.schedule.find(
          (s) =>
            format(new Date(s.date), "yyyy-MM-dd") ===
            format(new Date(date), "yyyy-MM-dd")
        );

        if (!entry) {
          row.push(""); // no schedule for this day
          return;
        }

        // By the day's rule (lib/rotaCategories.js). Quoted: a name or a
        // place can hold a comma.
        row.push(`"${describeEntry(entry).replace(/"/g, '""')}"`);
      });

      return row.join(",");
    });

    // 3. Combine into CSV content
    const csv = [headers.join(","), ...rows].join("\n");
    // 4. Trigger download
    const csvContent = `data:text/csv;charset=utf-8,${csv}`;
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", "WeeklySchedule.csv");
    document.body.appendChild(link);
    link.click();

    logCsvExport({
      source: "weeklyRota",
      label: "Weekly rota schedule",
      rowCount: rows.length,
    }).catch(() => {});
  };

  return (
    <div className="p-4">
      <Card>
        <CardHeader>
          <div className="flex justify-between items-center">
            <div>
              <CardTitle>Weekly schedule</CardTitle>
              <CardDescription>
                You can update and approve the schedule for the week .
              </CardDescription>
            </div>
            <div className="inline-flex gap-2">
              <AddWeeklyRota />
              <AddCategory />
            </div>
          </div>
        </CardHeader>
        {isLoading ? (
          <div className="h-20 w-full flex justify-center items-center">
            <Loader2 className="size-10 animate-spin text-neutral-500 text-center w-full" />
          </div>
        ) : (
          <CardContent>
            {/* An open week is a copy, so it is closed once these are made. */}
            <RotaLeaveNotice onUpdated={closeWeek} />
            {newData &&
              newData?.map((item) => (
                <Collapsible
                  open={isOpen === item?.weekStartDate}
                  onOpenChange={() => handleOpen(item)}
                  key={item?.weekStartDate}
                  className="mb-4"
                >
                  <div className="w-full py-4 px-6 border-x border-t rounded-t-lg">
                    <div className="flex items-center justify-between w-full">
                      <div className="flex items-center gap-4">
                        <CardTitle className="flex flex-col items-start gap-2">
                          <div className="flex items-center gap-2">
                            Week of{" "}
                            {format(
                              parseISO(item?.weekStartDate),
                              "MMMM d, yyyy"
                            )}
                            <Button
                              variant={"ghost"}
                              size={"icon"}
                              type="button"
                              className="text-sm hover:text-indigo-600 cursor-pointer text-indigo-600 hover:bg-indigo-100"
                              onClick={() => generateScheduleCSV(item)}
                            >
                              <Download />
                            </Button>
                            <RotaHistoryDialog
                              rotaId={item?._id}
                              weekStartDate={item?.weekStartDate}
                            />
                          </div>
                          <Badge
                            variant="outline"
                            className={`border-none flex-col items-start gap-1 text-indigo-600 p-0`}
                          >
                            <div className="flex gap-2">
                              <span className="inline-flex gap-2">
                                <CheckCheck className="w-4 h-4" />
                                {item?.approvedStatus} (
                                {item?.approvedCount || 0})
                              </span>
                              <span className="inline-flex gap-2">
                                <User className="w-4 h-4" />
                                {item?.result?.employeeName}
                              </span>
                              <span className="inline-flex gap-2">
                                <CalendarDays className="w-4 h-4" />
                                {/* createdAt first: submitDate held the server's
                                    start time on rotas saved before that was fixed. */}
                                {format(
                                  item?.createdAt || item?.submitDate || new Date(),
                                  "PPP"
                                )}
                              </span>
                              <span className="inline-flex gap-2">
                                <CalendarClock className="w-4 h-4" />
                                {format(
                                  item?.approvedDate || new Date(),
                                  "PPP"
                                )}
                              </span>
                            </div>
                          </Badge>
                        </CardTitle>
                      </div>
                      {/*  export csv button */}
                      <ChevronDown
                        onClick={() => handleOpen(item)}
                        className="h-5 w-5"
                      />
                    </div>
                  </div>
                  <CollapsibleContent className="border-x border-b rounded-b-lg">
                    <CardContent>
                      {schedules?.length === 0 ? (
                        <div className="h-20 w-full flex justify-center items-center">
                          <span className="text-neutral-500">
                            No schedule for this week
                          </span>
                        </div>
                      ) : (
                        <WeekRotaTable
                          isLoading={isLoading}
                          currentWeek={item?.weekStartDate}
                          schedules={schedules}
                          setSchedules={setSchedules}
                          queryKey={queryKey}
                          memoizedSchedules={{
                            weekId: item._id,
                            version: openVersion,
                          }}
                          onSaved={setOpenVersion}
                        />
                      )}
                    </CardContent>
                  </CollapsibleContent>
                </Collapsible>
              ))}
            {totalCount > 10 && (
              <PaginationWithLinks
                pageSize={pagePerData}
                totalCount={totalCount || 0}
                page={currentPage}
                pageSizeSelectOptions={{
                  pageSizeOptions: [10, 20, 30, 40],
                }}
              />
            )}
          </CardContent>
        )}
      </Card>
    </div>
  );
};

export default Rota;
