"use client";
import React, { useState } from "react";
import { useBankHolidayRule } from "@/lib/holiday";
import LeaveForm from "./leave-form";
import { useFetchSelectQuery } from "@/hooks/use-query";
import { getSelectLeaveRequestForEmployee } from "@/server/selectServer/selectServer";
import { differenceInDays, isBefore } from "date-fns";
import { LeaveRequestTableNew } from "./request-table";
import { toast } from "sonner";
import { AddLeaveRequest } from "./request";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useSubmitMutation } from "@/hooks/use-mutate";
import { storeEmployeeLeaveData } from "@/server/leaveServer/leaveRequestServer";
import { AddEmploeeLeave } from "../addEmployeeLeave/addEmplyoeeLeave";
import { sickNoteField, useSickNoteUpload } from "./sick-note-field";
import { dayLengthField } from "./day-length-field";
import { dayLengthOf, daysCharged } from "@/lib/leaveDayLength";
import { useCheckRotaForLeave } from "@/components/rotaLeave/rotaLeavePrompt";

// A new request starts as full days; the radio needs a value to show.
const NEW_REQUEST = { dayLength: "full" };

export default function LeaveContainer() {
  const { isClosedDay } = useBankHolidayRule();
  const checkRota = useCheckRotaForLeave();
  const [showDialog, setShowDialog] = useState(false);
  const [isEdit, setIsEdit] = useState(false);
  const [initialValues, setInitialValues] = useState(null);

  const handleClose = () => {
    setInitialValues(null);
    setIsEdit(false);
    setShowDialog(false);
    setIsEdit(false);
  };

  const { mutate: submitLeaveRequest } = useSubmitMutation({
    mutationFn: async (data) => {
      const response = await storeEmployeeLeaveData(data, initialValues?._id);
      // Editing somebody else's request approves it on its new dates.
      if (response?.success && initialValues?._id) {
        checkRota({
          employeeId: initialValues.employeeId,
          dates: [...(initialValues.leaveDates || []), ...(data.leaveDates || [])],
        });
      }
      return response;
    },
    // The key LeaveRequestTableNew below actually queries. "leave-requests"
    // matched nothing and only appeared to work while every mutation refetched
    // the whole cache.
    invalidateKey: ["employee-leave-request"],
    onSuccessMessage: () => "Leave request submitted successfully",
    onClose: () => handleClose(),
  });

  const handleAdd = () => {
    setInitialValues(NEW_REQUEST);
    setIsEdit(false);
    setShowDialog(true);
  };
  const handleEdit = (item) => {
    setInitialValues({ ...item, dayLength: dayLengthOf(item) });
    setIsEdit(true);
    setShowDialog(true);
  };

  const { data: leaveTypes = [] } = useFetchSelectQuery({
    queryKey: ["leave-types"],
    fetchFn: getSelectLeaveRequestForEmployee,
  });

  const { prepareSickNote } = useSickNoteUpload();

  const handleSubmit = async (data) => {
    // ✅ Task1 : Implement the logic to submit the leave request
    // ✅ Task2 : Check the validation like Start Date, End Date
    // ✅ Task3 : Check if End date is before Start date
    // ✅ Task4 : Check if the leave type is selected
    // ✅ Task5 : Count the number of days between the start and end dates
    // ✅ Task6 : Check if the employee has enough leave balance
    // ✅ Task7 : Submit the leave request
    const { leaveType, leaveDates } = data;

    // A long sick leave cannot go in without its note — the upload happens
    // first so the request carries the stored reference, not the raw file.
    const noteResult = await prepareSickNote(data);
    if (!noteResult.success) {
      return toast.warning(noteResult.message);
    }
    data = { ...data, sickNote: noteResult.sickNote };
    // const isBeforeEndDate = isBefore(
    //   new Date(leaveEndDate),
    //   new Date(leaveStartDate)
    // );
    // if (isBeforeEndDate) {
    //   toast.warning("End date should be after start date");
    //   return;
    // }
    // const totalCount = differenceInDays(leaveEndDate, leaveStartDate) + 1;

    const result = leaveTypes.find((item) => item.label === leaveType);
    // A half day takes half a day per date off the balance.
    const charged = daysCharged(leaveDates.length, data.dayLength);
    if (!initialValues?._id) {
      if (result?.total < charged)
        return toast.warning(
          `${leaveType} is only available for ${result?.total} days`
        );
      if (
        (!leaveType === "Annual Leave" || !leaveType === "Unpaid Leave") &&
        charged > result?.remaining
      )
        return toast.warning(
          `You have only ${result?.remaining} days left for ${leaveType}`
        );
      submitLeaveRequest({ ...data, totalCount: leaveDates.length });
    } else {
      submitLeaveRequest({ ...data, totalCount: leaveDates.length });
    }
  };

  const fields = [
    {
      name: "leaveType",
      labelText: "Leave Type",
      type: "select",
      options: leaveTypes,
      size: true,
      disabled: isEdit,
      validationOptions: {
        required: "Please select a leave type",
      },
    },
    dayLengthField,
    // {
    //   name: "leaveStartDate",
    //   labelText: "Start Date",
    //   type: "date",
    //   placeholder: "Select Start Date",
    //   validationOptions: {
    //     required: "Start Date is required",
    //     // don't select dates before today
    //     validate: (value) => {
    //       if (value) {
    //         return isBefore(value, new Date())
    //           ? "Start Date cannot be before today"
    //           : true;
    //       }
    //       return true;
    //     },
    //   },
    //   disabled: (date) => isBefore(date, new Date()),
    // },
    // {
    //   name: "leaveEndDate",
    //   labelText: "End Date",
    //   type: "date",
    //   placeholder: "Select End Date",
    //   hideIf: {
    //     field: "leaveType",
    //     value: "Half Day",
    //   },
    //   validationOptions: {
    //     required: "End Date is required",
    //     // don't select dates before today
    //     validate: (value) => {
    //       if (value) {
    //         return isBefore(value, new Date())
    //           ? "End Date cannot be before today"
    //           : true;
    //       }
    //       return true;
    //     },
    //   },
    //   disabled: (date) => isBefore(date, new Date()),
    // },
    {
      name: "leaveDates",
      labelText: "Date Range",
      type: "multidate",
      placeholder: "Select Date Range",
      validationOptions: {
        required: "Date Range is required",
        validate: (value) => {
          if (!value || value.length === 0) {
            return "Please select at least one date";
          }
          return true;
        },
      },
      // See leave-request-new.jsx: not offered when the company closes on
      // bank holidays, and enforced again server-side.
      disabled: (date) => isBefore(date, new Date()) || isClosedDay(date),
    },
    {
      name: "leaveReason",
      labelText: "Reason (optional)",
      type: "textarea",
      placeholder: "Enter Reason",
      size: true,
    },
    sickNoteField,
  ];

  return (
    <div className="mt-4">
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <CardTitle>Leave Requests</CardTitle>
              <CardDescription>List of leave requests</CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <AddLeaveRequest title={"Add Leave"} onAdd={handleAdd} />
              <AddEmploeeLeave />
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <LeaveRequestTableNew onEdit={handleEdit} />
        </CardContent>
      </Card>
      <LeaveForm
        showDialog={showDialog}
        setShowDialog={handleClose}
        // fields={fields.filter((f) => !isEdit || f.name !== "leaveType")}
        fields={fields}
        initialValues={initialValues}
        handleSubmit={handleSubmit}
        isEdit={isEdit}
        stickyFooter
      />
    </div>
  );
}
