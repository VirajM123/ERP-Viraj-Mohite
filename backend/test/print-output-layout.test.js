import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { calculatePrintLoadTotal } from "../printLoadData.js";
import { nearestWholeRupee, roundMoney } from "../../shared/moneyRounding.js";

const dashboardSource = readFileSync(new URL("../../src/Dashboard.jsx", import.meta.url), "utf8");

const amountStart = dashboardSource.indexOf("const resolveSalesInvoicePrintNetAmount =");
const amountEnd = dashboardSource.indexOf("\n};", amountStart) + 3;
assert.ok(amountStart >= 0 && amountEnd > amountStart);
const resolveSalesInvoicePrintNetAmount = runInNewContext(
  `${dashboardSource.slice(amountStart, amountEnd)}\nresolveSalesInvoicePrintNetAmount`,
  { nearestWholeRupee, roundMoney }
);

const originalAmountStart = dashboardSource.indexOf("const resolveSalesInvoicePrintOriginalNetAmount =");
const originalAmountEnd = dashboardSource.indexOf("\n};", originalAmountStart) + 3;
assert.ok(originalAmountStart >= 0 && originalAmountEnd > originalAmountStart);
const resolveSalesInvoicePrintOriginalNetAmount = runInNewContext(
  `${dashboardSource.slice(originalAmountStart, originalAmountEnd)}\nresolveSalesInvoicePrintOriginalNetAmount`,
  { nearestWholeRupee, roundMoney }
);

const roundingAmountStart = dashboardSource.indexOf("const resolveSalesInvoicePrintRoundingAmount =");
const roundingAmountEnd = dashboardSource.indexOf("\n};", roundingAmountStart) + 3;
assert.ok(roundingAmountStart >= 0 && roundingAmountEnd > roundingAmountStart);
const resolveSalesInvoicePrintRoundingAmount = runInNewContext(
  `${dashboardSource.slice(roundingAmountStart, roundingAmountEnd)}\nresolveSalesInvoicePrintRoundingAmount`
);

const printLoadHeaderStart = dashboardSource.indexOf("const resolvePrintLoadHeader =");
const printLoadHeaderEnd = dashboardSource.indexOf("\n});", printLoadHeaderStart) + 4;
assert.ok(printLoadHeaderStart >= 0 && printLoadHeaderEnd > printLoadHeaderStart);
const resolvePrintLoadHeader = runInNewContext(
  `${dashboardSource.slice(printLoadHeaderStart, printLoadHeaderEnd)}\nresolvePrintLoadHeader`
);

const paginationStart = dashboardSource.indexOf("const PRINT_LOAD_ROWS_PER_PAGE = 30;");
const paginationFunctionStart = dashboardSource.indexOf("const paginatePrintLoadRows =", paginationStart);
const paginationEnd = dashboardSource.indexOf("\n};", paginationFunctionStart) + 3;
assert.ok(paginationStart >= 0 && paginationEnd > paginationFunctionStart);
const paginatePrintLoadRows = runInNewContext(
  `${dashboardSource.slice(paginationStart, paginationEnd)}\npaginatePrintLoadRows`
);

test("sales invoice print uses saved payable or the Sales screen rounding rule", () => {
  assert.equal(resolveSalesInvoicePrintNetAmount({
    savedNetAmount: 1200,
    calculatedNetAmount: 1200.49,
  }), 1200);
  assert.equal(resolveSalesInvoicePrintNetAmount({
    savedNetAmount: 472.5,
    calculatedNetAmount: 472.5,
  }), 473);
  assert.equal(resolveSalesInvoicePrintNetAmount({
    savedNetAmount: 1000.49,
    calculatedNetAmount: 1000.49,
  }), 1000);
  assert.equal(resolveSalesInvoicePrintNetAmount({
    savedNetAmount: null,
    calculatedNetAmount: 1200.49,
  }), 1200);
  assert.equal(resolveSalesInvoicePrintNetAmount({
    savedNetAmount: "",
    calculatedNetAmount: 1200.5,
  }), 1201);
  assert.equal(resolveSalesInvoicePrintNetAmount({
    savedNetAmount: null,
    calculatedNetAmount: 1200.49,
    creditNoteAmount: 100.25,
  }), 1100);
  assert.equal(resolveSalesInvoicePrintOriginalNetAmount({
    savedOriginalNetAmount: null,
    calculatedNetAmount: 1200.49,
  }), 1200);
  assert.equal(resolveSalesInvoicePrintOriginalNetAmount({
    savedOriginalNetAmount: null,
    calculatedNetAmount: 1200.49,
    creditNoteAmount: 100.25,
  }), 1200);
  // Bills saved with paise before whole-rupee saving still print whole.
  assert.equal(resolveSalesInvoicePrintNetAmount({
    savedNetAmount: 371.3,
    calculatedNetAmount: 556.95,
    creditNoteAmount: 185.65,
  }), 371);
  assert.equal(resolveSalesInvoicePrintOriginalNetAmount({
    savedOriginalNetAmount: 472.5,
    calculatedNetAmount: 472.5,
  }), 473);
  assert.equal(resolveSalesInvoicePrintRoundingAmount({
    calculatedNetAmount: 472.5,
    payableAmount: 473,
  }), 0.5);
});

test("Print Load keeps list vehicle and driver details when API header omits them", () => {
  const header = resolvePrintLoadHeader({
    narration: "Driver name",
    vehicleNo: "",
    driverMobile: "",
    driverNo: "",
  }, {
    vehicleNo: "MH 12 AB 1234",
    driverMobile: "8956895689",
    driverNo: "DB",
  });

  assert.deepEqual(
    JSON.parse(JSON.stringify(header)),
    {
      narration: "Driver name",
      vehicleNo: "MH 12 AB 1234",
      driverMobile: "8956895689",
      driverNo: "DB",
    }
  );
});

test("Print Load pagination caps pages at 30 rows and preserves order", () => {
  const rows = Array.from({ length: 61 }, (_, index) => index + 1);
  const pages = paginatePrintLoadRows(rows);
  assert.deepEqual(Array.from(pages, (page) => page.length), [30, 30, 1]);
  assert.deepEqual(Array.from(pages).flatMap((page) => Array.from(page)), rows);
  assert.deepEqual(JSON.parse(JSON.stringify(paginatePrintLoadRows([]))), [[]]);
});

test("Print Load read response includes vehicle and driver details", async () => {
  const serverSource = readFileSync(new URL("../server.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const start = serverSource.indexOf('app.get("/api/print-load"');
  const end = serverSource.indexOf("\n});", start) + 4;
  assert.ok(start >= 0 && end > start);

  const load = {
    LoadSeries: "LD",
    LoadNo: 12,
    LoadDate: "2026-12-18",
    Narration: "Driver name",
    DeliveryBoyCode: "DRV-12",
    DriverMobile: "9876543210",
    VehicleNo: "MH12 AB 1234",
    Bills: [],
  };
  let handler;
  runInNewContext(serverSource.slice(start, end), {
    app: { get: (_path, ...args) => { handler = args.at(-1); } },
    ensureConnection: () => {},
    securityRouter: { authorizeRequest: () => () => {} },
    LoadHeader: { findOne: () => ({ lean: async () => load }) },
    SettleLoad: { findOne: () => ({ lean: async () => null }) },
    calculateLoadWeight: () => 0,
    calculatePrintLoadTotal,
    buildPrintLoadPartyRows: () => [],
    buildPrintLoadProductRows: () => [],
    console,
  });

  const response = { json(body) { this.body = body; return this; } };
  await handler({
    auth: { distributorId: "D", firmId: "F" },
    query: { loadSeries: "LD", loadNo: "12", reportLevel: "party_wise" },
  }, response);

  assert.deepEqual(
    [
      response.body.header.narration,
      response.body.header.driverNo,
      response.body.header.driverMobile,
      response.body.header.vehicleNo,
    ],
    ["Driver name", "DRV-12", "9876543210", "MH12 AB 1234"]
  );
});
