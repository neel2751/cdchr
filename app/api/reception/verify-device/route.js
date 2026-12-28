import mongoose from "mongoose";
import { NextResponse } from "next/server";
import { connect } from "@/db/db";
import { escapeTenant } from "@/lib/tenantContext";
import OfficeUserModel from "@/models/officeModel";

/**
 * May this reception desk session carry on, on this screen?
 *
 * Asked by proxy.js on every /hr request. Login already refuses a screen that
 * is not on the desk's list (verifyCredentials in server/authServer); this is
 * what ends a session that is *already open* when an administrator revokes the
 * screen, turns the lock on, or deactivates the desk.
 *
 * WHY THE LOOKUP LIVES HERE. It used to be `verifyDevice`, a "use server"
 * action, which had two problems:
 *
 *   - proxy.js calls this route without a cookie, so there was no tenant, and
 *     under TENANT_ENFORCEMENT=enforce the scoped findById threw. The route
 *     answered 401, proxy.js treated any non-OK answer as "let it through",
 *     and the device lock was never enforced on an open session at all.
 *   - Escaping the tenant inside a server action would have published an
 *     endpoint that hands back any company's desk record, authorised screens
 *     included, to anyone with an id. A route that answers yes or no does not.
 *
 * Same shape as /api/account/status: unscoped, but pinned to the id taken from
 * the caller's own signed session token.
 *
 * Answers 200 with `authorized` for a real decision, and 5xx only when it could
 * not decide — proxy.js lets the request through on the latter, so a database
 * blip does not sign every desk out.
 */
export async function POST(req) {
  try {
    const { employeeId, deviceId } = await req.json();
    if (!employeeId || !mongoose.Types.ObjectId.isValid(employeeId)) {
      return NextResponse.json({ authorized: false, reason: "no-account" });
    }

    await connect();
    const desk = await escapeTenant(
      "proxy: reception device check by employeeId",
      () =>
        OfficeUserModel.findById(employeeId)
          .select("isActive delete enforceDeviceLock authorizedDevices.deviceId")
          .lean(),
    );

    if (!desk || desk.delete === true || desk.isActive === false) {
      return NextResponse.json({ authorized: false, reason: "inactive" });
    }

    const onList =
      Boolean(deviceId) &&
      (desk.authorizedDevices || []).some((d) => d?.deviceId === deviceId);
    if (desk.enforceDeviceLock && !onList) {
      return NextResponse.json({ authorized: false, reason: "device" });
    }

    return NextResponse.json({ authorized: true });
  } catch (error) {
    console.error("verify-device error:", error?.message);
    return NextResponse.json({ message: "Could not check" }, { status: 500 });
  }
}
