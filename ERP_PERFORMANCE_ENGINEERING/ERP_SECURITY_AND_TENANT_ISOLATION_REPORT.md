# Security and tenant isolation

Cross-feature alternatives now share one scoped permission read per decision. The implementation retains known-permission validation, admin handling, default non-admin permissions and permission evaluation. There is no cross-request permission cache. The test counts exactly one scoped lookup and rejects an unknown permission even for an admin.

Existing report tenant predicates are retained. Full authentication, session, concurrency and tenant-isolation verification against representative staging data is pending.
