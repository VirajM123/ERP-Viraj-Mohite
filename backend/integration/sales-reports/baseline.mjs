// Records what the earlier Sales Report endpoints return for the same documents.
import { writeFileSync } from "node:fs";
import { login } from "./seed.mjs";
const call = await login("main"); const clerk = await login("clerk");
const q = (o) => new URLSearchParams({ distributorId: "D1", firmId: "F1", fromDate: "2026-04-01", toDate: "2026-12-25", ...o });
const sum = (rows, key) => Math.round((rows || []).reduce((t, r) => t + Number(r[key] || 0), 0) * 100) / 100;
const out = {};
const crit = async (o) => (await call("GET", `/reports/party-sales/criteria?${q(o)}`)).json;
for (const companyCode of ["", "GPI"]) { const c = await crit({ companyCode }); out[`criteria company=${companyCode || "All"}`] = { companies: c.companies?.length, parties: c.parties?.length, areas: c.areas?.length, salesmen: c.salesmen?.length }; }
out["criteria without any report permission"] = (await clerk("GET", `/reports/party-sales/criteria?${q({ companyCode: "GPI" })}`)).status;
const products = (await call("GET", `/reports/product-sales/criteria?${q({ companyCode: "GPI" })}`)).json; out["product list for GPI (3 exist)"] = products.products?.map((p) => p.productCode);
for (const withCreditNote of ["no", "yes"]) for (const [n, route, o] of [["party summary", "party-sales", {}], ["party details", "party-sales", { reportLevel: "salesDetails" }], ["all party summary", "all-party-sales", {}], ["all party details", "all-party-sales", { reportLevel: "salesDetails" }]]) {
  const r = (await call("GET", `/reports/${route}?${q({ withCreditNote, ...o })}`)).json;
  out[`${n} CN=${withCreditNote}`] = { rows: r.rows?.length, gross: sum(r.rows, "grossAmount"), net: sum(r.rows, "netAmount"), freeQty: sum(r.rows, "freeQty") };
}
const pw = (await call("GET", `/reports/product-wise-sales?${q({ })}`)).json.data; out["product wise"] = { rows: pw.length, net: sum(pw, "NetAmount"), boxLineRate: pw.filter((r) => r.BillNo === 1).map((r) => [r.productCode, r.Qty, r.Rate, r.AMT]) };
const net = ["netAmount"].map(async (orderBy) => (await call("GET", `/reports/party-sales?${q({ orderBy })}`)).json.rows.map((r) => r.netAmount)); out["party orderBy=netAmount returns"] = await net[0];
for (const slug of ["sales-register", "daily-sales", "company-sales", "salesman-sales", "sales-return-register", "sales-return-analysis", "top-selling-products"]) {
  const r = (await call("GET", `/p0/reports/catalog/${slug}?${q({})}`)).json; const rows = r.rows || [];
  out[slug] = { rows: rows.length, taxable: sum(rows, "TaxableValue"), tax: sum(rows, "Tax"), net: sum(rows, rows[0]?.Total !== undefined ? "Total" : rows[0]?.ReturnValue !== undefined ? "ReturnValue" : "Sales"), qty: sum(rows, "Quantity") };
}
const reg = (await call("GET", `/p0/reports/catalog/sales-register?${q({})}`)).json.rows.filter((r) => ["S-11", "S-14"].includes(r.Invoice)); out["register rows of returned bills"] = reg;
const st = (await call("GET", `/reports/stock-and-sales?${q({ toDate: "2026-12-28" })}`)).json; out["stock-and-sales"] = st.data?.map((r) => [r.CompanyCode, r.ProductCode, r.Unit, "open", r.Opening, "sales", r.Sales, "free", r.FreeQty, "cn", r.CreditNote, "close", r.Closing, "amt", r.SalesAmount]);
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
