"use client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { checkPassword } from "@/server/receptionServer/receptionServer";
import { Loader2, LogOut } from "lucide-react";
import { signOut } from "next-auth/react";
import React from "react";

/**
 * Signing the desk out.
 *
 * Asks for the desk's password, so a visitor cannot sign the screen out and
 * leave it on the login page. One dialog: this used to be an "Are you
 * absolutely sure?" alert that then opened a second dialog for the password,
 * two confirmations for one action.
 *
 * There is no length check here. It refused anything over 20 characters,
 * which the password rules (lib/passwordStrength.js) have no upper limit on,
 * so a desk with a long password could not sign out at all. The server
 * compares the password; that is the only check that matters.
 */
export default function ReceptionLogout() {
  const [open, setOpen] = React.useState(false);
  const [error, setError] = React.useState("");
  const [pending, setPending] = React.useState(false);

  const onOpenChange = (next) => {
    setOpen(next);
    if (!next) setError("");
  };

  const handleLogout = async (e) => {
    e.preventDefault();
    const password = new FormData(e.currentTarget).get("password");
    if (!password) {
      setError("Enter the desk password to sign out.");
      return;
    }
    setPending(true);
    setError("");
    try {
      const result = await checkPassword(password);
      if (result?.success) {
        await signOut();
        return;
      }
      setError(result?.message || "That password is not right.");
    } catch {
      setError("Could not check the password. Try again.");
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="text-slate-600"
        onClick={() => setOpen(true)}
      >
        <LogOut />
        <span className="hidden sm:inline">Sign out</span>
      </Button>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-sm">
          <form onSubmit={handleLogout} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Sign out of the desk</DialogTitle>
              <DialogDescription>
                Enter the reception password to sign this screen out.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="desk-password">Password</Label>
              <Input
                type="password"
                id="desk-password"
                name="password"
                autoComplete="current-password"
                autoFocus
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "desk-password-error" : undefined}
              />
              {error ? (
                <p
                  id="desk-password-error"
                  className="text-sm text-destructive"
                >
                  {error}
                </p>
              ) : null}
            </div>
            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="destructive" disabled={pending}>
                {pending ? <Loader2 className="animate-spin" /> : null}
                Sign out
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
