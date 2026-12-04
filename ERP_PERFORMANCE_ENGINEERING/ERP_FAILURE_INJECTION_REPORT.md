# Failure injection

The isolated suite includes prior lost-response, unknown commit, over-allocation and failed reservation cases. The authorization middleware retains its error forwarding and missing-scope denial.

No fresh ERP-wide process-crash, pool-exhaustion or network partition campaign was run. Separate production-readiness tests must verify rollback and the operation marker after failure in save, edit, delete and reversal flows.
