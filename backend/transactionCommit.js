const hasErrorLabel = (error, label) =>
  typeof error?.hasErrorLabel === "function"
    ? error.hasErrorLabel(label)
    : Array.isArray(error?.errorLabels) && error.errorLabels.includes(label);

export const isRetryableTransactionError = (error) => {
  if (hasErrorLabel(error, "TransientTransactionError")) return true;
  if (Number(error?.code) === 112) return true;
  if (Number(error?.code) === 251) return true;
  const message = String(error?.message || "").toLowerCase();
  return message.includes("write conflict") ||
    message.includes("transienttransactionerror") ||
    message.includes("please retry your operation");
};

export const commitTransactionReliably = async (session, maxAttempts = 3) => {
  let attempt = 0;
  let unknownCommit;

  while (attempt < maxAttempts) {
    try {
      return await session.commitTransaction();
    } catch (error) {
      attempt += 1;
      if (!hasErrorLabel(error, "UnknownTransactionCommitResult")) {
        // A later failure cannot establish that the earlier commit did not succeed.
        throw unknownCommit ?? error;
      }
      unknownCommit = error;
      if (attempt >= maxAttempts) throw unknownCommit;
    }
  }
};

export async function runRetryableTransaction(
  session, work, { maxAttempts = 5, maxElapsedMs = 20000, jitter = Math.random,
    wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {},
) {
  const started = performance.now();
  for (let attempt = 0; ; attempt++) {
    session.startTransaction({ writeConcern: { w: "majority" } });
    try {
      const result = await work(attempt);
      await commitTransactionReliably(session);
      return result;
    } catch (error) {
      if (hasErrorLabel(error, "UnknownTransactionCommitResult")) throw error;
      if (session.inTransaction()) await session.abortTransaction();
      if (!isRetryableTransactionError(error)) throw error;
      const delay = Math.min(500, 40 * 2 ** Math.min(attempt, 4)) * (0.5 + jitter());
      if (attempt + 1 >= maxAttempts || performance.now() - started + delay >= maxElapsedMs) {
        error.statusCode = 503;
        throw error;
      }
      await wait(delay);
    }
  }
}
