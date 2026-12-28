/**
 * The reception desk's device lock.
 *
 * Two halves, both of which were broken:
 *
 *   1. Who may change a desk's list of screens. addDevice, revokeDevice,
 *      toggleDeviceLock and setDeviceLocation checked only the company's plan,
 *      so any signed-in account could call them — the desk itself included,
 *      which could add its own screen or switch its own lock off.
 *   2. Whether an open desk session is still allowed. The check proxy.js asks
 *      (/api/reception/verify-device) is called without a cookie, so it has no
 *      tenant; under enforcement its lookup threw, the route answered 401, and
 *      proxy.js let every request through.
 *
 * Needs a LOCAL database — it writes. The script refuses anything else.
 *
 *   MONGO_DB_URL="mongodb://127.0.0.1:27017/cdchr_receptiondevices" \
 *   TENANT_ENFORCEMENT=enforce \
 *   node --import ./scripts/lib/action-loader.mjs scripts/test-reception-devices.mjs
 */
import assert from "node:assert";
import dotenv from "dotenv";
import mongoose from "mongoose";

import { actAs } from "./lib/session-stub.mjs";

dotenv.config();

const results = [];
let withTenant = (fn) => fn();

function check(name, fn, { tenant = true } = {}) {
  return Promise.resolve()
    .then(() => (tenant ? withTenant(fn) : fn()))
    .then(() => results.push(["pass", name]))
    .catch((e) => results.push(["FAIL", `${name} — ${e.message}`]));
}

async function main() {
  const uri = process.env.MONGO_DB_URL;
  if (!uri || !/127\.0\.0\.1|localhost/.test(uri)) {
    console.error("Set MONGO_DB_URL to a LOCAL database — this script writes.");
    process.exit(1);
  }
  if (process.env.TENANT_ENFORCEMENT !== "enforce") {
    console.error("Set TENANT_ENFORCEMENT=enforce — the route's bug only shows under it.");
    process.exit(1);
  }

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });

  const devices = await import("@/server/deviceServer/deviceManagementServer");
  const { POST: verifyDevice } = await import(
    "@/app/api/reception/verify-device/route"
  );
  const { runWithTenant } = await import("@/lib/tenantContext");
  const RoleBased = (await import("@/models/rolebasedModel")).default;
  const OfficeUser = (await import("@/models/officeModel")).default;

  await mongoose.connection.db.collection("rolebaseds").deleteMany({});
  await mongoose.connection.db.collection("officeusers").deleteMany({});

  const tenantId = new mongoose.Types.ObjectId();
  withTenant = (fn) => runWithTenant(String(tenantId), fn);

  const ids = {
    superAdmin: new mongoose.Types.ObjectId(),
    receptionAdmin: new mongoose.Types.ObjectId(),
    otherAdmin: new mongoose.Types.ObjectId(),
    plainUser: new mongoose.Types.ObjectId(),
  };
  const as = (key, role) =>
    actAs({ _id: String(ids[key]), role, tenantId: String(tenantId) });

  const desk = await withTenant(async () => {
    await RoleBased.create([
      {
        name: "Reception manager",
        employeeId: ids.receptionAdmin,
        isActive: true,
        permissions: ["/admin/reception"],
      },
      {
        name: "Admin without reception",
        employeeId: ids.otherAdmin,
        isActive: true,
        permissions: ["/admin/attendance"],
      },
    ]);
    return OfficeUser.create({
      name: "Front desk",
      email: `desk-${tenantId}@example.test`,
      password: "x",
      isReception: true,
      enforceDeviceLock: true,
      authorizedDevices: [{ deviceId: "known-screen" }],
    });
  });
  const deskId = String(desk._id);
  const asDesk = () =>
    actAs({ _id: deskId, role: "reception", tenantId: String(tenantId) });

  // ---- 1. Who may change the list -------------------------------------------

  const refused = (res) =>
    assert.equal(res?.success, false, `expected a refusal, got ${JSON.stringify(res)}`);
  const allowed = (res) =>
    assert.equal(res?.success, true, `expected success, got ${JSON.stringify(res)}`);

  await check("the desk itself cannot add its own screen", async () => {
    asDesk();
    refused(await devices.addDevice({ userId: deskId, deviceId: "sneaky" }));
  });
  await check("the desk itself cannot switch its lock off", async () => {
    asDesk();
    refused(await devices.toggleDeviceLock({ userId: deskId, isEnabled: false }));
  });
  await check("an ordinary employee cannot revoke a screen", async () => {
    as("plainUser", "user");
    refused(await devices.revokeDevice({ userId: deskId, deviceId: "known-screen" }));
  });
  await check("an admin without the Reception screen cannot add one", async () => {
    as("otherAdmin", "admin");
    refused(await devices.addDevice({ userId: deskId, deviceId: "x" }));
  });
  await check("an admin without the Reception screen cannot move one", async () => {
    as("otherAdmin", "admin");
    refused(
      await devices.setDeviceLocation({ userId: deskId, deviceId: "known-screen", locationId: null }),
    );
  });
  await check("nothing above reached the database", async () => {
    const row = await OfficeUser.findById(deskId).lean();
    assert.equal(row.enforceDeviceLock, true);
    assert.deepEqual(row.authorizedDevices.map((d) => d.deviceId), ["known-screen"]);
  });
  await check("an admin granted the Reception screen can add one", async () => {
    as("receptionAdmin", "admin");
    allowed(await devices.addDevice({ userId: deskId, deviceId: "second-screen" }));
  });
  await check("a super admin can revoke one", async () => {
    as("superAdmin", "superAdmin");
    allowed(await devices.revokeDevice({ userId: deskId, deviceId: "second-screen" }));
  });

  // ---- 2. The check proxy.js asks, with no tenant and no session -------------

  actAs(null);
  const ask = async (body) => {
    const res = await verifyDevice(
      new Request("http://test/api/reception/verify-device", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: await res.json() };
  };
  const noTenant = { tenant: false };

  await check(
    "a registered screen is allowed",
    async () => {
      const r = await ask({ employeeId: deskId, deviceId: "known-screen" });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.authorized, true);
    },
    noTenant,
  );
  await check(
    "an unregistered screen is refused, with a 200 so proxy.js acts on it",
    async () => {
      const r = await ask({ employeeId: deskId, deviceId: "unknown-screen" });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.authorized, false);
    },
    noTenant,
  );
  await check(
    "a session with no screen id is refused while the lock is on",
    async () => {
      const r = await ask({ employeeId: deskId });
      assert.equal(r.body.authorized, false);
    },
    noTenant,
  );
  await check(
    "the answer carries nothing but the decision",
    async () => {
      const r = await ask({ employeeId: deskId, deviceId: "known-screen" });
      assert.deepEqual(Object.keys(r.body).sort(), ["authorized"]);
    },
    noTenant,
  );

  await withTenant(() =>
    OfficeUser.updateOne({ _id: desk._id }, { enforceDeviceLock: false }),
  );
  await check(
    "with the lock off any screen is allowed",
    async () => {
      const r = await ask({ employeeId: deskId, deviceId: "unknown-screen" });
      assert.equal(r.body.authorized, true);
    },
    noTenant,
  );

  await withTenant(() =>
    OfficeUser.updateOne({ _id: desk._id }, { isActive: false }),
  );
  await check(
    "a deactivated desk is refused even with the lock off",
    async () => {
      const r = await ask({ employeeId: deskId, deviceId: "known-screen" });
      assert.equal(r.body.authorized, false);
    },
    noTenant,
  );

  await mongoose.disconnect();

  for (const [status, name] of results) console.log(`${status}  ${name}`);
  const failed = results.filter(([s]) => s === "FAIL").length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
