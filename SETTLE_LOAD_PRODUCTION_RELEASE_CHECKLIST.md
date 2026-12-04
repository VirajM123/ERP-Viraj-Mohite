# Settle Load production release checklist

Release is pending full-workload verification and explicit approval.

- Replay the same settlement operation after interruption and verify exactly one receipt, allocation and journal per intended posting.
- Test ordinary users, multiple firms, simultaneous direct receipts, mixed cheque/cash, historical allocations, cancellations, stock reversal and transaction rollback.
- Record browser paint, field readiness and save-to-confirmed-commit P95 for realistic 100, 150 and 200 bill fixtures, using the same conditions for both variants.
- Confirm normal backup and restore procedures, frontend/API compatibility and permission boundaries before release. Evaluate index migrations separately against measured query plans.
- Monitor commit duration, retries, unconfirmed saves, receipt and journal totals, and load status through the normal staged rollout. Roll back the code if reconciliation or error rates regress. Review any data correction separately.
