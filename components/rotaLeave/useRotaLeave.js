import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

/** The changes waiting on the rota page — components/rotaLeave/rotaLeaveNotice.jsx. */
export const ROTA_LEAVE_KEY = ["rotaLeaveChanges"];

/**
 * Refresh every view of a saved rota: the list, the "Add Weekly Rota" popup,
 * the history and the leave changes waiting. They are cached apart and kept for
 * ten minutes, so a change made through one would otherwise leave the others
 * showing — and offering to save — the week as it was.
 */
export function useRefreshRotas() {
  const queryClient = useQueryClient();
  return useCallback(() => {
    for (const queryKey of [
      ["weekRotaSuperAdmin"],
      ["officeAttendance"],
      ["weeklyRotaVersions"],
      ROTA_LEAVE_KEY,
    ]) {
      queryClient.invalidateQueries({ queryKey });
    }
  }, [queryClient]);
}
