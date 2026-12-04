const hasErrorLabel = (error, label) =>
  typeof error?.hasErrorLabel === "function"
    ? error.hasErrorLabel(label)
    : Array.isArray(error?.errorLabels) && error.errorLabels.includes(label);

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
  session, work, { maxAttempts = 5, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {},
) {
  for (let attempt = 0; ; attempt++) {
    session.startTransaction();
    try {
      const result = await work(attempt);
      await commitTransactionReliably(session);
      return result;
    } catch (error) {
      if (hasErrorLabel(error, "UnknownTransactionCommitResult")) throw error;
      if (session.inTransaction()) await session.abortTransaction();
      if (!hasErrorLabel(error, "TransientTransactionError") || attempt + 1 >= maxAttempts) throw error;
      await wait(40 * 2 ** attempt);
    }
  }
}
