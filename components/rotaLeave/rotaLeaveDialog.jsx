"use client";

import React from "react";
import { format } from "date-fns";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useSubmitMutation } from "@/hooks/use-mutate";
import { describeEntry } from "@/lib/rotaCategories";
import { dayKey } from "@/lib/rotaLeave";
import { applyRotaLeaveChanges } from "@/server/weeklyRotaServer/rotaLeaveServer";
import { useRefreshRotas } from "./useRotaLeave";

const keyOf = (update, change) => `${update.rotaId}|${update.employeeId}|${change.date}`;

/** Noon, so the day is the same one in any time zone the browser is in. */
const asDay = (key, pattern) => format(new Date(`${key}T12:00:00`), pattern);

/**
 * "Sam is on this rota — update it?" Every change is shown before it is made,
 * ticked, so the usual answer is one click and a day can still be left out.
 *
 * Mounted only while there is something to ask, so its ticks always start full.
 *
 * @param {{ updates: object[], onClose: () => void, onUpdated?: () => void }} props
 *   `updates` from getRotaLeaveChanges()
 */
export function RotaLeaveDialog({ updates, onClose, onUpdated = () => {} }) {
  const refreshRotas = useRefreshRotas();
  const [skipped, setSkipped] = React.useState(() => new Set());

  const all = updates.flatMap((u) => u.changes);
  const chosen = updates
    .map((u) => ({
      rotaId: u.rotaId,
      employeeId: u.employeeId,
      dates: u.changes.filter((c) => !skipped.has(keyOf(u, c))).map((c) => c.date),
    }))
    .filter((u) => u.dates.length);
  const count = chosen.reduce((total, u) => total + u.dates.length, 0);

  const toggle = (key) =>
    setSkipped((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const { mutate: update, isPending } = useSubmitMutation({
    mutationFn: async () => {
      const response = await applyRotaLeaveChanges(chosen);
      // On a refusal too: it means the rota or the leave has moved on.
      refreshRotas();
      return response;
    },
    onSuccessMessage: (message) => message || "Rota updated",
    onClose: () => {
      onUpdated();
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => !open && !isPending && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Update the weekly rota?</DialogTitle>
          <DialogDescription>
            {all.every((c) => c.action === "restore")
              ? "The saved rota still shows this as leave. Put the shifts back?"
              : "The saved rota does not match approved leave on these days."}{" "}
            Only the ticked days change.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {updates.map((u) => (
            <div key={`${u.rotaId}|${u.employeeId}`} className="rounded-lg border">
              <div className="border-b px-3 py-2 text-sm">
                <span className="font-medium">{u.employeeName}</span>
                <span className="text-muted-foreground">
                  {" "}
                  · week of {asDay(dayKey(u.weekStartDate), "d MMM yyyy")}
                </span>
              </div>
              <ul className="divide-y">
                {u.changes.map((change) => {
                  const key = keyOf(u, change);
                  return (
                    <li key={key}>
                      <label className="flex cursor-pointer items-start gap-3 px-3 py-2 text-sm">
                        <Checkbox
                          className="mt-0.5"
                          checked={!skipped.has(key)}
                          onCheckedChange={() => toggle(key)}
                          disabled={isPending}
                        />
                        <span className="w-24 shrink-0">{asDay(change.date, "EEE d MMM")}</span>
                        <span className="flex flex-wrap items-center gap-x-2">
                          <span className="text-muted-foreground">
                            {describeEntry(change.from)}
                          </span>
                          <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" aria-label="to" />
                          <span className="font-medium">{describeEntry(change.to)}</span>
                          {change.guessed && (
                            <span className="basis-full text-xs text-amber-700">
                              No earlier shift was saved, so this is your usual one. You can
                              change it on the rota.
                            </span>
                          )}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={isPending}>
            Not now
          </Button>
          <Button type="button" onClick={() => update()} disabled={isPending || !count}>
            {isPending ? "Updating…" : `Update rota (${count} day${count === 1 ? "" : "s"})`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
