# Permanent report verification runner

The inventory is `inventory.json`. The runner uses disposable MongoDB and the existing authenticated outstanding/stock integration harness; it never uses production data.

Examples from `D:\ERP-Viraj-Mohite\backend`:

```powershell
node integration/report-verification/runner.mjs --category stock --mode calculation
node integration/report-verification/runner.mjs --report SP012 --mode calculation
node integration/report-verification/runner.mjs --category sales --mode filters
node integration/report-verification/runner.mjs --mode browser
node integration/report-verification/runner.mjs --mode export
```

`TEST_EXECUTION_RESULTS.json` is generated under `ERP_REPORT_ACCURACY_AUDIT`. Unsupported or not-yet-fixtured modes remain `NOT TESTED`; the runner does not manufacture API, browser, or export results.
