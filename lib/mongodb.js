import mongoose from "mongoose";
/**
 * Creates a Mongoose ObjectId from a string.
 * @param {string} id - The id string to convert.
 * @returns {mongoose.Types.ObjectId}
 */
export function createObjectId(id) {
  return new mongoose.Types.ObjectId(id);
}

/**
 * Checks if a string is a valid Mongoose ObjectId.
 * @param {string} id - The id string to validate.
 * @returns {boolean}
 */
export function isValidObjectId(id) {
  return mongoose.isValidObjectId(id);
}

/**
 * Start a new Mongoose session.
 * Use for transactions, etc.
 */
export async function startSession() {
  return await mongoose.startSession();
}

export async function withTransaction(callback) {
  const session = await startSession();
  try {
    session.startTransaction();
    const result = await callback(session);
    await session.commitTransaction();
    return result;
  } catch (error) {
    console.log("❌ Transaction Error:", error);
    await session.abortTransaction();
    // A tenant-scope violation is a programming error, not a business failure.
    // Turning it into { success: false } would let it read as a normal rejected
    // operation and hide the bug, so it is rethrown.
    if (error?.isTenantScopeError) throw error;
    return {
      success: false,
      message: error.message,
      // MongoDB's own mark for "nothing was wrong with it, run it again".
      ...(error?.hasErrorLabel?.("TransientTransactionError")
        ? { transient: true }
        : {}),
    };
  } finally {
    session.endSession();
  }
}

/**
 * withTransaction(), run again when MongoDB asks for it: another transaction
 * touched the same record first, or a lock was busy for a few milliseconds.
 * Neither says anything about the request, and a failed attempt wrote nothing.
 *
 * `callback` may run more than once, so everything it does has to go through
 * the session it is given.
 *
 * @param {Function} callback
 * @param {string} busyMessage what to say if it is still busy after that —
 *   MongoDB's own wording is not something to show a person
 */
export async function withRetriedTransaction(callback, busyMessage) {
  const attempts = 4;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const result = await withTransaction(callback);
    if (!result?.transient) return result;
    if (attempt < attempts) {
      // Uneven, so two that collided do not collide again in step.
      await new Promise((done) => setTimeout(done, attempt * 40 + Math.random() * 60));
    }
  }
  return { success: false, message: busyMessage };
}
