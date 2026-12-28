"use client";

import { useEffect, useState, useRef } from "react";
import { io } from "socket.io-client";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import Image from "next/image";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ChevronDown, Loader2, MapPin, QrCode, RefreshCw } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useFetchSelectQuery } from "@/hooks/use-query";
import { getDeviceId } from "@/lib/clockEvidence";
import { getClockLocations } from "@/server/clockServer/locations";
import { getDeviceLocation } from "@/server/deviceServer/deviceManagementServer";
import { issueClockToken } from "@/server/clockServer/clockToken";

// A reception screen does not move. Remembering which office it stands in
// means the question is asked once per device, not once per code.
const REMEMBERED = "cdchr.receptionLocationId";

/**
 * The clock-in code on a reception screen.
 *
 * The code used to be minted by the socket server and held in a Map in its
 * memory. Nothing outside that process could see it, so the server action that
 * actually wrote the attendance record had no way to mark one as spent — it
 * verified the signature and let the code go on working for its whole life.
 * Minting through a server action instead puts the code in the database, where
 * redeeming it can be a single conditional write.
 *
 * The socket is still here, but only to listen: it is what tells this screen
 * that someone has just used the code so it can come off the display.
 */
export default function OfficeQRCode({ siteId, className }) {
  const [qrData, setQrData] = useState("");
  const [tokenExpired, setTokenExpired] = useState(false);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isRequesting, setIsRequesting] = useState(false);
  // When the code on screen stops working, for the countdown under it.
  const [expiresAt, setExpiresAt] = useState(null);
  // Why there is no code, when the server refused one. Shown as it is: the
  // dialog used to say "The QR code has expired" for every failure, including
  // ones where no code was ever issued.
  const [requestError, setRequestError] = useState("");
  // Read once, lazily, rather than in an effect: an effect that seeds state
  // from storage is the cascading-render pattern, and the value is available
  // synchronously anyway.
  const [locationId, setLocationId] = useState(() => {
    try {
      return window.localStorage.getItem(REMEMBERED) || "";
    } catch {
      // Private window, or storage blocked. The picker just asks each time.
      return "";
    }
  });
  const [shownLocation, setShownLocation] = useState("");
  // What the screen itself says it is, once the device has been looked up.
  // `null` while unknown, `{}` once we know it is not enrolled.
  const [enrolled, setEnrolled] = useState(null);
  // This screen's own fingerprint, shown so it can be read off and given to an
  // administrator. Without it the Hardware ID field on the Reception screen is
  // unfillable: the fingerprint is computed in this browser and appeared
  // nowhere, so there was no way to discover what to type.
  const [myDeviceId, setMyDeviceId] = useState("");
  const [copied, setCopied] = useState(false);
  const currentTokenRef = useRef("");
  const socketRef = useRef(null);
  const expiryTimerRef = useRef(null);

  const clearCode = () => {
    setQrData("");
    setTokenExpired(true);
    setIsDialogOpen(false);
    currentTokenRef.current = "";
  };

  // Only asked for on an office screen: a site screen already knows where it
  // is from its siteId.
  const { data: locations = [] } = useFetchSelectQuery({
    queryKey: ["clockLocations"],
    fetchFn: getClockLocations,
  });
  const offices = locations.filter((l) => !l.projectSiteId);

  // Ask the device where it is. A reception screen is a fixed object in a
  // fixed room, so it can answer this itself — which is better than asking the
  // person standing at it, who may work at either office and whose answer used
  // to live in this browser's localStorage: lost on a cache clear, different
  // in a private window, and silently wrong if mis-picked.
  useEffect(() => {
    if (siteId) return; // a site screen already knows from its siteId
    let cancelled = false;

    (async () => {
      try {
        const deviceId = await getDeviceId();
        if (cancelled) return;
        setMyDeviceId(deviceId || "");
        const res = deviceId
          ? await getDeviceLocation({ deviceId })
          : { data: "{}" };
        if (cancelled) return;
        setEnrolled(res?.success ? JSON.parse(res.data || "{}") : {});
      } catch {
        // Fingerprinting blocked, or the lookup failed. Fall back to asking,
        // which is what this screen did before enrolment existed.
        if (!cancelled) setEnrolled({});
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [siteId]);

  // The enrolled location wins over anything remembered in this browser.
  const boundLocationId = enrolled?.locationId || "";
  const effectiveLocationId = boundLocationId || locationId;

  // Only ask when the screen cannot answer for itself and there is a genuine
  // choice: one office is no question, and an enrolled screen has settled it.
  const needsChoice =
    !siteId && !boundLocationId && enrolled !== null && offices.length > 1;

  useEffect(() => {
    socketRef.current = io({ withCredentials: true });

    socketRef.current.on("connect", () => {
      console.log("Office device connected");
    });

    socketRef.current.on("office-qr-used", (token) => {
      if (token && currentTokenRef.current && token !== currentTokenRef.current)
        return;
      clearCode();
    });

    return () => {
      socketRef.current?.disconnect();
      if (expiryTimerRef.current) clearTimeout(expiryTimerRef.current);
    };
  }, []);

  const generateQRCode = async () => {
    setQrData("");
    setTokenExpired(false);
    setRequestError("");
    setExpiresAt(null);
    currentTokenRef.current = "";
    setIsDialogOpen(true);
    setIsRequesting(true);
    if (expiryTimerRef.current) clearTimeout(expiryTimerRef.current);

    try {
      const res = await issueClockToken({
        siteId: siteId || null,
        locationId: !siteId && effectiveLocationId ? effectiveLocationId : null,
      });
      if (!res?.success) {
        setRequestError(res?.message || "Could not get a code. Try again.");
        return;
      }

      const { token, qrDataUrl, expiresAt, locationName } = JSON.parse(res.data);
      setShownLocation(locationName || "");
      currentTokenRef.current = token;
      setQrData(qrDataUrl);
      setExpiresAt(new Date(expiresAt).getTime());

      // The code's own lifetime, read from the server's answer rather than
      // assumed here — the two drifting apart is how a screen ends up showing
      // a code the server has already stopped accepting.
      const msLeft = new Date(expiresAt).getTime() - Date.now();
      expiryTimerRef.current = setTimeout(clearCode, Math.max(0, msLeft));
    } catch (err) {
      console.log("Could not request a code:", err);
      setRequestError("Could not get a code. Check the connection and try again.");
    } finally {
      setIsRequesting(false);
    }
  };

  const chooseLocation = (id) => {
    setLocationId(id);
    try {
      window.localStorage.setItem(REMEMBERED, id);
    } catch {
      // Not remembering is a minor annoyance, not a failure.
    }
  };


  const closeDialog = () => {
    setIsDialogOpen(false);
    setQrData("");
    setTokenExpired(false);
    setRequestError("");
  };

  const hasCode = Boolean(qrData) && !tokenExpired;

  return (
    <div className="space-y-3">
      {needsChoice ? (
        <div className="space-y-1">
          <Select value={locationId} onValueChange={chooseLocation}>
            <SelectTrigger className="h-11 w-full">
              <SelectValue placeholder="Which office is this screen in?" />
            </SelectTrigger>
            <SelectContent>
              {offices.map((o) => (
                <SelectItem key={o._id} value={o._id}>
                  {o.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-slate-500">
            Remembered in this browser only.
          </p>
        </div>
      ) : null}

      <Button
        onClick={generateQRCode}
        disabled={(needsChoice && !locationId) || (!siteId && enrolled === null)}
        className={cn(
          "h-12 text-base bg-indigo-600 hover:bg-indigo-700",
          className,
        )}
      >
        <QrCode className="size-5" />
        Request a code
      </Button>

      {/* Setup details for an administrator, folded away. They used to sit
          open in the middle of the attendance card, a hardware fingerprint
          and enrolment instructions addressed to nobody standing at the desk. */}
      {!siteId && myDeviceId ? (
        <details className="group text-xs text-slate-500">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 select-none hover:text-slate-700">
            <MapPin className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">
              {boundLocationId && enrolled?.locationName
                ? `Recording at ${enrolled.locationName}`
                : "This screen is not registered to an office"}
            </span>
            <ChevronDown
              className="ml-auto size-3.5 shrink-0 transition-transform group-open:rotate-180"
              aria-hidden
            />
          </summary>
          <div className="mt-2 space-y-2 rounded-lg border bg-slate-50 p-3 text-slate-600">
            {boundLocationId && enrolled?.locationName ? (
              <p>
                Attendance scanned here is recorded at{" "}
                <strong>{enrolled.locationName}</strong>
                {enrolled.source === "screen"
                  ? ". This screen is registered to it."
                  : ", from this reception account. Registering the screen"
                    + " itself, using the ID below, keeps it right even if"
                    + " somebody else signs in."}
              </p>
            ) : (
              <p>
                An administrator can register this screen to an office under
                Reception &rarr; Devices, using the ID below, so nobody has to
                choose each time.
              </p>
            )}
            <div className="flex items-center gap-2">
              <span className="shrink-0">Screen ID</span>
              <code className="min-w-0 truncate rounded bg-white px-1.5 py-0.5 font-mono text-[11px]">
                {myDeviceId}
              </code>
              <Button
                variant="outline"
                size="sm"
                className="h-6 px-2 text-[11px]"
                onClick={() => {
                  // Clipboard needs a secure context and can be refused; the
                  // ID is on screen either way, so a failure just means typing.
                  navigator.clipboard
                    ?.writeText(myDeviceId)
                    .then(() => setCopied(true))
                    .catch(() => setCopied(false));
                }}
              >
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
          </div>
        </details>
      ) : null}

      <Dialog
        open={isDialogOpen}
        onOpenChange={(next) => (next ? setIsDialogOpen(true) : closeDialog())}
      >
        <DialogContent className="max-h-screen w-full overflow-y-auto sm:max-w-md">
          <DialogHeader className="text-center sm:text-center">
            <DialogTitle className="text-xl">
              {requestError
                ? "No code this time"
                : tokenExpired
                  ? "Code expired"
                  : "Scan with your phone"}
            </DialogTitle>
            <DialogDescription>
              {requestError
                ? requestError
                : tokenExpired
                  ? "This code has run out. Request a new one."
                  : "Scan it from your account on your phone to clock in, take a break or clock out. Each code works once."}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col items-center gap-3 py-2">
            {hasCode ? (
              <Image
                src={qrData}
                alt="Clock-in code"
                width={288}
                height={288}
                className="size-72 rounded-lg border object-contain p-2"
              />
            ) : (
              <div className="flex size-72 items-center justify-center rounded-lg border border-dashed bg-slate-50 text-sm text-slate-500">
                {isRequesting ? (
                  <Loader2 className="size-8 animate-spin text-slate-400" />
                ) : (
                  <QrCode className="size-16 text-slate-300" aria-hidden />
                )}
              </div>
            )}
            {hasCode ? (
              <div className="text-center text-sm text-slate-600">
                {shownLocation ? (
                  <p>
                    Recording at{" "}
                    <span className="font-medium text-slate-900">
                      {shownLocation}
                    </span>
                  </p>
                ) : null}
                {expiresAt ? <CodeCountdown until={expiresAt} /> : null}
              </div>
            ) : null}
          </div>
          <DialogFooter className="gap-2 sm:justify-center">
            <Button variant="outline" className="h-11 flex-1" onClick={closeDialog}>
              Close
            </Button>
            {!hasCode && !isRequesting ? (
              <Button
                className="h-11 flex-1 bg-indigo-600 hover:bg-indigo-700"
                onClick={generateQRCode}
              >
                <RefreshCw />
                New code
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Seconds left on the code on screen. Purely a display: the timer above is
 *  what actually takes the code down. */
function CodeCountdown({ until }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [until]);
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  return (
    <p className="tabular-nums text-slate-500" aria-live="off">
      Expires in {seconds}s
    </p>
  );
}
