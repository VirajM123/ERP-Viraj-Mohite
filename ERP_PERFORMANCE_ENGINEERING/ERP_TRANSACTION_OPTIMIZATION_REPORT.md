# Transaction optimization

The new Purchase Register processing iterates the already filtered, sorted query result, preserving company and supplier matching. This changes report computation only. The prior settlement batching evidence remains in force for its isolated workloads. [Phase 2 settlement](../SETTLE_LOAD_ADVANCED_BACKEND_OPTIMIZATION_REPORT.md)

The separate sales catalog conflict and whole-transaction retry investigation remain open. Changed transaction writes, bulk settlement receipt inserts, and range counters require isolated rollback, historical numbering and concurrency comparisons before release.
