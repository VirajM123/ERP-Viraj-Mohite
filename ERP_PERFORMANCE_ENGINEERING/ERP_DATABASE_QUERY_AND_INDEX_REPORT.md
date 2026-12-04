# Database queries and indexes

Cross-feature authorization previously queried the same active security document for each applicable permission alternative. The new scoped resolver reads it once and still checks registered permissions before applying admin or permission defaults. The counting test models two previous lookups and verifies one scoped lookup.

Credit Control retains its database reads and projections. It replaces repeated in-memory joins with one pass over sales bills and opening balances. Earlier receipt index evidence and the disposable migration are documented separately. Production index plans and migration remain pending. [Receipt index evidence](../SETTLE_LOAD_INDEX_OPTIMIZATION_REPORT.md)
