# Business logic protection contract

ERP performance patches must preserve tenant and firm scope, permissions, financial calculations, stock keys and quantity rules, receipt numbering, and historic record semantics. Financial writes stay atomic and verified before confirmation. Commit recovery retains the idempotency key.

For this increment, verify exact account matching, bill and opening allocation calculations, due-date behavior, sorted purchase rows, and fail-closed permission outcomes. Any change to transaction behavior requires an isolated before-and-after reconciliation and failure test.
