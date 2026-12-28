"use client";

import React from "react";
import { CalendarSync } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useFetchQuery } from "@/hooks/use-query";
import { getRotaLeaveChanges } from "@/server/weeklyRotaServer/rotaLeaveServer";
import { RotaLeaveDialog } from "./rotaLeaveDialog";
import { ROTA_LEAVE_KEY } from "./useRotaLeave";

/**
 * The rota page's reminder that saved weeks no longer match approved leave:
 * the question was closed on the leave screen, or whoever approved the leave
 * cannot edit the rota. Shows nothing when they agree.
 */
export function RotaLeaveNotice({ onUpdated }) {
  const [open, setOpen] = React.useState(false);
  const { data } = useFetchQuery({
    fetchFn: getRotaLeaveChanges,
    params: {},
    queryKey: ROTA_LEAVE_KEY,
  });
  const updates = data?.newData || [];
  if (!updates.length) return null;

  const days = updates.reduce((total, u) => total + u.changes.length, 0);
  const people = new Set(updates.map((u) => u.employeeId)).size;

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
      <span className="flex items-center gap-2">
        <CalendarSync className="h-4 w-4 shrink-0" />
        Leave has changed since these rotas were saved: {days} day{days === 1 ? "" : "s"} for{" "}
        {people} {people === 1 ? "person" : "people"}.
      </span>
      <Button type="button" size="sm" onClick={() => setOpen(true)}>
        Review and update
      </Button>
      {open && (
        <RotaLeaveDialog
          updates={updates}
          onClose={() => setOpen(false)}
          onUpdated={onUpdated}
        />
      )}
    </div>
  );
}
