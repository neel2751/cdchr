"use client";
import Image from "next/image";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionProvider } from "next-auth/react";
import { format } from "date-fns";
import ReceptionLogout from "./logout";
import { brandCompanyName } from "@/lib/tenant";
import ScreenViewLogger from "@/components/screenViewLogger";

/**
 * The reception desk chrome.
 *
 * Split out of layout.jsx for the same reason as the employee portal's shell:
 * the providers need the client, so the plan check could not live in a
 * "use client" layout.
 *
 * `branding` arrives from the layout rather than a context: this is the only
 * thing on the reception desk that needs it, and the desk deliberately does
 * not mount the admin shell's providers. The header named one specific
 * customer and pointed its logo at that customer's own website, so every other
 * company's reception screen greeted visitors with the wrong firm.
 */
export default function ReceptionShell({ children, branding = null }) {
  // Once per mount. `new QueryClient()` in the render body threw the cache
  // away on every re-render of the shell.
  const [queryClient] = React.useState(() => new QueryClient());
  const companyName = brandCompanyName(branding);
  const logo = branding?.logoUrl || "/images/Interiorlogo.svg";
  return (
    <SessionProvider>
      <QueryClientProvider client={queryClient}>
        {/* Which screens the desk opens. See the admin shell. */}
        <ScreenViewLogger />
        <div className="flex min-h-screen flex-col bg-slate-50">
          <header className="sticky top-0 z-40 border-b bg-white/95 backdrop-blur">
            <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
              <div className="flex min-w-0 items-center gap-3">
                <Image
                  src={logo}
                  alt=""
                  width={80}
                  height={80}
                  className="h-8 w-auto shrink-0"
                />
                <div className="min-w-0 leading-tight">
                  <p className="truncate text-base font-semibold text-slate-900 sm:text-lg">
                    {companyName}
                  </p>
                  <p className="text-xs text-slate-500">Reception</p>
                </div>
              </div>
              <div className="flex items-center gap-4">
                <DeskClock />
                <ReceptionLogout />
              </div>
            </div>
          </header>
          <main className="flex-1">
            <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
              {children}
            </div>
          </main>
        </div>
      </QueryClientProvider>
    </SessionProvider>
  );
}

// The current minute, as a store React can subscribe to. A number rather than
// a Date so that repeated reads within the same minute compare equal.
const minuteNow = () => Math.floor(Date.now() / 60_000) * 60_000;
const subscribeToClock = (onChange) => {
  const id = setInterval(onChange, 15_000);
  return () => clearInterval(id);
};

/**
 * The time, for whoever is standing at the desk.
 *
 * Nothing on the server: its clock and timezone are not the screen's, so a
 * server-rendered time would mismatch on hydration.
 */
function DeskClock() {
  const minute = React.useSyncExternalStore(
    subscribeToClock,
    minuteNow,
    () => null,
  );
  if (minute === null) return null;
  const now = new Date(minute);
  return (
    <div className="hidden text-right leading-tight sm:block" aria-live="off">
      <p className="text-base font-semibold tabular-nums text-slate-900">
        {format(now, "HH:mm")}
      </p>
      <p className="text-xs text-slate-500">{format(now, "EEEE d MMMM")}</p>
    </div>
  );
}
