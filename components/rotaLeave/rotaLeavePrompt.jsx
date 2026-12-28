"use client";

import React from "react";
import { getRotaLeaveChanges } from "@/server/weeklyRotaServer/rotaLeaveServer";
import { RotaLeaveDialog } from "./rotaLeaveDialog";
import { useRefreshRotas } from "./useRotaLeave";

const CheckRota = React.createContext(() => {});

/**
 * Call with `{ employeeId, dates }` once somebody's leave has been approved,
 * added or rolled back. If a saved rota no longer matches, the question opens;
 * otherwise nothing happens. Outside <RotaLeavePrompt> it does nothing.
 */
export const useCheckRotaForLeave = () => React.useContext(CheckRota);

/** Wraps the leave screens and holds the question they lead to. */
export function RotaLeavePrompt({ children }) {
  const refreshRotas = useRefreshRotas();
  const [updates, setUpdates] = React.useState([]);

  const check = React.useCallback(
    async ({ employeeId, dates }) => {
      // The rota page's badges come from leave, which has just changed.
      refreshRotas();
      try {
        const response = await getRotaLeaveChanges({ employeeId: String(employeeId), dates });
        // Refused is the ordinary answer for somebody who runs leave but not
        // the rota, or a company without one. The leave itself went through,
        // so there is nothing to report.
        if (response?.success) setUpdates(JSON.parse(response.data));
      } catch (error) {
        console.log("Rota check after leave failed:", error?.message);
      }
    },
    [refreshRotas]
  );

  return (
    <CheckRota.Provider value={check}>
      {children}
      {updates.length > 0 && (
        <RotaLeaveDialog updates={updates} onClose={() => setUpdates([])} />
      )}
    </CheckRota.Provider>
  );
}
