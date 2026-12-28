import { Button } from "@/components/ui/button";
import { RotaLeavePrompt } from "@/components/rotaLeave/rotaLeavePrompt";
import LeaveContainer from "./LeaveContainer";

export function LeaveRequestForm() {
  // Around the whole screen: a row's own buttons are gone the moment its status
  // changes, and the question about the rota comes after that.
  return (
    <RotaLeavePrompt>
      <LeaveContainer />
    </RotaLeavePrompt>
  );
}

export const AddLeaveRequest = ({ onAdd, title }) => (
  <Button onClick={onAdd}>{title || "Add Leave Request"}</Button>
);
