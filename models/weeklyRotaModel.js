import mongoose from "mongoose";
import { applyTenantScope } from "@/lib/tenantPlugin";

const attendance = new mongoose.Schema({
  employeeId: {
    type: mongoose.Types.ObjectId,
    ref: "OfficeEmploye",
  },
  employeeName: {
    type: String,
  },
  schedule: Array, // if it is not work so make Object again
});

const weeklyRotaSchema = new mongoose.Schema(
  {
    weekStartDate: {
      type: Date,
    },
    attendanceData: [attendance],
    submitDate: {
      type: Date,
      // The function, not a call to it: `new Date()` here ran once, so every
      // rota was stamped with the moment the server last started.
      default: Date.now,
    },
    // we have to make one for approve  and reject
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "OfficeEmploye",
    },
    approvedCount: {
      type: Number,
      default: 0,
    },
    approvedDate: {
      type: Date,
    },
    approvedStatus: {
      type: String,
      enum: ["Approved", "Rejected", "Pending"],
      default: "Approved",
    },
    rejectedReason: {
      type: String,
    },
    status: {
      enum: ["Active", "Inactive"],
      default: "Active",
      type: String,
    },
    // Current version number; incremented on every edit. The full history of
    // each version lives in the WeeklyRotaVersion collection.
    version: {
      type: Number,
      default: 1,
    },
    isDeleted: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true }
);

// Tenant scoping (lib/tenantPlugin.js). Must run before the model is
// compiled, or the hooks and tenantId field are not attached.
applyTenantScope(weeklyRotaSchema, "WeeklyRota");

const WeeklyRotaModel =
  mongoose.models.WeeklyRota || mongoose.model("WeeklyRota", weeklyRotaSchema);
export default WeeklyRotaModel;
