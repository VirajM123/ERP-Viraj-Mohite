// Seeds the disposable database: a functional firm through the real API, awkward
// legacy documents, other tenants, and a 50,000-line firm for speed checks.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import mongoose from "mongoose";
import { hashPassword } from "../../auth.js";
import { periodControl } from "../disposable-api.js";
import { API_PORT, requireDisposable } from "./environment.mjs";

export const PASSWORD = "SyntheticSales9!";
export const TENANTS = { main: { distributorId: "D1", firmId: "F1" }, sister: { distributorId: "D1", firmId: "F2" }, other: { distributorId: "D2", firmId: "F9" }, scale: { distributorId: "D5", firmId: "F5" }, huge: { distributorId: "D6", firmId: "F6" }, audit: { distributorId: "D7", firmId: "F7" } };
const base = `http://127.0.0.1:${API_PORT}/api`;

export async function connect(statePath) {
  await mongoose.connect(requireDisposable(JSON.parse(readFileSync(statePath, "utf8")).uri));
  return mongoose.connection.db;
}
export async function login(user) {
  const { firmId } = TENANTS[user] || TENANTS.main;
  const answer = await (await fetch(`${base}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userName: `user-${user}`, password: PASSWORD, firmId }) })).json();
  assert.ok(answer.token, `login ${user}: ${JSON.stringify(answer)}`);
  return async (method, route, body) => {
    const response = await fetch(base + route, { method, headers: { authorization: `Bearer ${answer.token}`, "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: body && JSON.stringify(body) });
    return { status: response.status, json: await response.json().catch(() => ({})) };
  };
}

async function seed(db) {
  await db.dropDatabase();
  const password = await hashPassword(PASSWORD);
  for (const [key, scope] of Object.entries(TENANTS)) {
    await db.collection("Mas_Register").insertOne({ ...scope, userName: `user-${key}`, password, firmCode: scope.firmId, firmName: `Synthetic ${key}`, role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0 });
  }
  // An ordinary user of the main firm without any report permission.
  await db.collection("Mas_User").insertOne({ ...TENANTS.main, userName: "user-clerk", password, firmName: "Synthetic main", role: "USER", isActive: true, sessionVersion: 0 });
  await db.collection("Mas_SecuritySetup").insertOne({ ...TENANTS.main, userId: "user-clerk", isActive: true, permissions: {} });

  const a = TENANTS.main;
  const put = (name, rows, scope = a) => db.collection(name).insertMany(rows.map((row) => ({ ...scope, isActive: true, ...row })));
  const companies = [{ _id: new mongoose.Types.ObjectId(), companyCode: "GPI", companyName: "GODFREY PRODUCTS" }, { _id: new mongoose.Types.ObjectId(), companyCode: "NES", companyName: "NESTLE FOODS" }];
  await put("Mas_Company", companies);
  await put("Mas_Area", [{ areaCode: "A1", areaName: "DHBADI" }, { areaCode: "A2", areaName: "NARHE" }, { areaCode: "A3", areaName: "UNMAPPED AREA" }]);
  await put("Mas_Salesman", [{ salesmanCode: "S1", salesmanName: "RAVI" }, { salesmanCode: "S2", salesmanName: "SUNIL" }, { salesmanCode: "S3", salesmanName: "NO MAPPING" }]);
  await put("Mas_Godown", [{ godownCode: "G1", godownName: "Main" }, { godownCode: "G2", godownName: "Annex" }]);
  await put("Mas_Account", [["P1", "SHREE TRADERS", "A1"], ["P2", "SHREE TRADERS", "A2"], ["P3", "ANAND, \"SUPER\" MARKET", "A1"], ["P4", "=HYPERLINK(\"x\")", "A2"], ["P5", "NEVER BILLED", "A1"]].map(([accountCode, accountName, areaCode]) => ({ accountCode, accountName, areaCode, accountGroup: "SUNDRY DEBTORS" })));
  await put("Mas_AreaToPartyMapping", [["GPI", "P1", "SHREE TRADERS", "A1", "DHBADI"], ["GPI", "P2", "SHREE TRADERS", "A2", "NARHE"], ["NES", "P3", "ANAND", "A1", "DHBADI"]].map(([companyCode, accountCode, accountName, areaCode, areaName]) => ({ companyCode, accountCode, accountName, areaCode, areaName })));
  await put("Mas_SalesmanAreaMapping", [{ companyCode: "GPI", areaCode: "A1", areaName: "DHBADI", salesmanCode: "S1", salesmanName: "RAVI" }]);
  // companyId is stored as the master _id for one product and as the code for another.
  await put("Mas_Product", [
    { productCode: "X", productName: "XTRA SOAP 100G", companyId: String(companies[0]._id), group: "SOAP", category: "HOME", basicUnit: "PCS", boxPack: 12, gst: 18 },
    { productCode: "Y", productName: "YUMMY BISCUIT", companyId: "GPI", group: "FOOD", category: "SNACK", basicUnit: "PCS", boxPack: 10, gst: 5 },
    { productCode: "Z", productName: "ZERO RATED SALT", companyId: "NES", group: "FOOD", category: "STAPLE", basicUnit: "PCS", boxPack: 1, gst: 0 },
    { productCode: "W", productName: "NEVER SOLD", companyId: "GPI", group: "FOOD", category: "SNACK", basicUnit: "PCS", boxPack: 1, gst: 5 },
  ]);
  const stock = [["X", 200, 157.33, 12], ["Y", 60, 41.37, 10], ["Z", 30, 22.5, 1]].flatMap(([ProdCode, MRP, SRate, BoxPack]) => ["G1", "G2"].map((GDCode) => ({ GDCode, ProdCode, Batch: "B1", MRP, SRate, PRate: SRate - 10, Qty: 5000, IsLocked: "N", BoxPack, InBoxPack: 1 })));
  await put("Mas_Stock", stock);
  await db.collection("Inv_StockMovement").insertMany(stock.map((row) => ({ ...a, sourceType: "OPENING_STOCK", sourceId: `${row.ProdCode}${row.GDCode}`, godown: row.GDCode, productCode: row.ProdCode, batch: "B1", mrp: row.MRP, quantityIn: 5000, quantityOut: 0, movementDate: "2025-04-01" })));
  await put("Mas_OtherAccount", [{ accountCode: "ROUND_OFF", accountName: "Round Off", accountGroup: "Expenses Indirect" }]);
  await db.collection("Acc_PeriodControl").insertOne(periodControl(a));

  const call = await login("main");
  const ok = async (...args) => { const r = await call(...args); assert.ok([200, 201].includes(r.status), `${args[0]} ${args[1]}: ${r.status} ${JSON.stringify(r.json).slice(0, 400)}`); return r.json; };
  const MASTER = { X: { mrp: 200, rate: 157.33, boxPack: 12 }, Y: { mrp: 60, rate: 41.37, boxPack: 10 }, Z: { mrp: 30, rate: 22.5, boxPack: 1 } };
  const line = (code, qty, free = 0, pct = {}, unit = "PCS") => {
    const { mrp, rate, boxPack } = MASTER[code]; const box = unit === "BOX";
    return { productCode: code, productName: code, batchNo: "B1", mrp, boxPack, units: unit, qty, free, rate: box ? Number((rate * boxPack).toFixed(4)) : rate, tprPct: pct.tpr || 0, schemePct: pct.sch || 0, starPct: pct.star || 0, cdPct: pct.cd || 0, salesUnitBasis: { basicUnit: "PCS", rateBasis: box ? "SELECTED" : "BASIC" } };
  };
  const PARTY = { P1: "SHREE TRADERS", P2: "SHREE TRADERS", P3: "ANAND, \"SUPER\" MARKET", P4: "=HYPERLINK(\"x\")" };
  const COMPANY = { GPI: "GODFREY PRODUCTS", NES: "NESTLE FOODS" }; const AREA = { A1: "DHBADI", A2: "NARHE" }; const MAN = { S1: "RAVI", S2: "SUNIL" };
  const payload = ([date, company, party, area, man, godown, items, extra = {}]) => ({ ...a, salesUnitVersion: 1, BillDate: date, BillSeries: "S", BillNo: 1, BillType: "Credit", SalesEntryType: "BILLING", CompanyCode: company, CompanyName: COMPANY[company], PartyCode: party, PartyName: PARTY[party], AreaCode: area, AreaName: AREA[area], SalesmanCode: man, SalesmanName: MAN[man], GDCode: godown, Godown: godown === "G1" ? "Main" : "Annex", items, ...extra });
  const bills = {};
  const sale = async (name, ...spec) => { const body = payload(spec); const r = await ok("POST", "/sales", body); bills[name] = { ...(r.bill || r.data), body }; };
  await sale("multi", "2026-05-10", "GPI", "P1", "A1", "S1", "G1", [line("X", 3, 1, { tpr: 2, sch: 3, cd: 1.5 }), line("Y", 2, 0, {}, "BOX")]);
  await sale("single", "2026-05-11", "GPI", "P1", "A1", "S1", "G1", [line("Y", 7)]);
  await sale("sameName", "2026-05-11", "GPI", "P2", "A2", "S2", "G1", [line("X", 5, 0, { star: 1 })], { BillType: "Cash" });
  await sale("igst", "2026-06-02", "NES", "P3", "A1", "S2", "G2", [line("X", 11), line("Z", 4)], { isIgst: "Y" });
  await sale("zeroRated", "2026-06-03", "NES", "P3", "A1", "S2", "G2", [line("Z", 10)]);
  await sale("adjusted", "2026-06-04", "GPI", "P4", "A2", "S1", "G1", [line("X", 9, 2)], { DisplayAmount: 11.25, CouponAmount: 4, AddLessAmount: 2.5 });
  await sale("yearEnd", "2026-03-31", "GPI", "P1", "A1", "S1", "G1", [line("X", 1)]);
  await sale("yearStart", "2026-04-01", "GPI", "P1", "A1", "S1", "G1", [line("X", 2)]);
  await sale("lastDay", "2026-12-25", "GPI", "P2", "A2", "S2", "G1", [line("Y", 3)]);
  await sale("counter", "2026-07-07", "GPI", "P2", "", "", "G1", [line("Y", 4)], { SalesEntryType: "COUNTER_SALES", BillSeries: "CS", BillType: "Cash" });
  await sale("cancelled", "2026-05-12", "GPI", "P1", "A1", "S1", "G1", [line("X", 50)]);
  await sale("edited", "2026-05-13", "GPI", "P1", "A1", "S1", "G1", [line("X", 40)]);
  await sale("partReturn", "2026-08-10", "GPI", "P1", "A1", "S1", "G1", [line("X", 10, 0, { cd: 2 }), line("Y", 6)]);
  await sale("fullReturn", "2026-08-11", "GPI", "P2", "A2", "S2", "G1", [line("X", 2)]);
  await sale("voidReturn", "2026-08-12", "GPI", "P1", "A1", "S1", "G1", [line("Y", 9)]);
  await sale("resaved", "2026-08-13", "NES", "P3", "A1", "S2", "G2", [line("X", 8)]);

  await ok("DELETE", `/sales/${bills.cancelled._id}`, { ...a, cancelReason: "test cancellation" });
  await ok("PUT", `/sales/${bills.edited._id}`, { ...bills.edited.body, BillNo: bills.edited.BillNo, items: [line("X", 6)] });
  let number = 0;
  const note = async (bill, date, items) => (await ok("POST", "/credit-note", { ...a, CreditNoteSeries: "CN", CreditNoteNo: ++number, VDate: date, BillSeries: "S", BillNo: bill.BillNo, PartyCode: bill.body.PartyCode, PartyName: bill.body.PartyName, GDCode: bill.body.GDCode, Godown: bill.body.Godown, CompanyCode: bill.body.CompanyCode, CompanyName: bill.body.CompanyName, SalesmanCode: bill.body.SalesmanCode, SalesmanName: bill.body.SalesmanName, items: items.map(([code, Qty]) => ({ ProductCode: code, ProductName: code, Batch: "B1", MRP: MASTER[code].mrp, Qty, PRate: 80, Rate: MASTER[code].rate, Unit: "PCS", TRN: "GDR" })) })).data;
  // Two notes on one bill, one of them in a later month than the bill.
  await note(bills.partReturn, "2026-08-20", [["X", 1]]);
  await note(bills.partReturn, "2026-09-02", [["X", 2], ["Y", 1]]);
  await note(bills.fullReturn, "2026-08-21", [["X", 2]]);
  const voided = await note(bills.voidReturn, "2026-08-22", [["Y", 2]]);
  await ok("DELETE", `/credit-note/${voided._id}`, a);
  await note(bills.resaved, "2026-08-23", [["X", 3]]);
  const saved = await db.collection("T_Sal_Header").findOne({ _id: new mongoose.Types.ObjectId(String(bills.resaved._id)) });
  await ok("PUT", `/sales/${bills.resaved._id}`, { ...bills.resaved.body, BillNo: saved.BillNo, CreditNoteAmount: saved.CreditNoteAmount });

  // Historical documents: fractional totals, no Rounding field, a time inside the
  // date, and a header without lines.
  const old = { SalesEntryType: "BILLING", BillType: "Credit", BillStatus: "ACTIVE", IsBillCancelled: false, CompanyCode: "GPI", CompanyName: "GODFREY PRODUCTS", AreaCode: "A2", AreaName: "NARHE", SalesmanCode: "S9", SalesmanName: "LEFT THE FIRM", PartyCode: "P4", PartyName: PARTY.P4, GDCode: "G1", Godown: "Main" };
  await put("T_Sal_Header", [
    { ...old, BillDate: "2026-04-15", BillSeries: "OLD", BillNo: 501, GrossAmount: 100.1, TaxableValue: 100.1, CGSTAmount: 9.01, SGSTAmount: 9.01, OriginalNetAmount: 118.12, NetAmount: 118.12, items: [{ productCode: "X", productName: "OLD SOAP NAME", unit: "PCS", qty: 1, free: 0, rate: 100.1, mrp: 200, grossAmt: 100.1, taxable: 100.1, cgst: 9.01, sgst: 9.01, igst: 0, amount: 118.12 }] },
    { ...old, BillDate: "2026-12-25T18:45:00.000Z", BillSeries: "OLD", BillNo: 502, GrossAmount: 50, TaxableValue: 50, OriginalNetAmount: 50, NetAmount: 50, items: [{ product: "Z - ZERO RATED SALT", unit: "PCS", qty: 2, free: 0, rate: 25, grossAmt: 50, taxable: 50, amount: 50 }] },
    { ...old, BillDate: "2026-04-16", BillSeries: "OLD", BillNo: 503, GrossAmount: 70, TaxableValue: 70, CGSTAmount: 1.75, SGSTAmount: 1.75, OriginalNetAmount: 73.5, NetAmount: 73.5, TotalQty: 7, items: [] },
  ]);
  // Same codes in another firm and another distributor must never appear.
  for (const scope of [TENANTS.sister, TENANTS.other]) {
    await put("Mas_Company", [{ companyCode: "GPI", companyName: `SECRET COMPANY ${scope.firmId}` }, { companyCode: "HID", companyName: `HIDDEN ${scope.firmId}` }], scope);
    await put("Mas_Area", [{ areaCode: "A1", areaName: `SECRET AREA ${scope.firmId}` }], scope);
    await put("Mas_Salesman", [{ salesmanCode: "S1", salesmanName: `SECRET MAN ${scope.firmId}` }], scope);
    await put("Mas_Account", [{ accountCode: "P1", accountName: `SECRET PARTY ${scope.firmId}` }], scope);
    await put("Mas_Product", [{ productCode: "X", productName: `SECRET PRODUCT ${scope.firmId}`, companyId: "GPI", basicUnit: "PCS" }], scope);
    await put("T_Sal_Header", [{ ...old, PartyCode: "P1", PartyName: `SECRET PARTY ${scope.firmId}`, BillDate: "2026-05-10", BillSeries: "S", BillNo: 1, OriginalNetAmount: 777777, NetAmount: 777777, items: [{ productCode: "X", productName: "SECRET", unit: "PCS", qty: 1, rate: 777777, grossAmt: 777777, taxable: 777777, amount: 777777 }] }], scope);
  }

  // For the speed checks, bills of 5 lines over 250 days: 50,000 lines for 1,200 customers, and 100,000 lines for 10,000 customers.
  for (const [s, perDay, customers, productCount, men] of [[TENANTS.scale, 40, 1200, 300, 12], [TENANTS.huge, 80, 10_000, 3000, 60]]) {
  const DAYS = 250; let bill = 0;
  await put("Mas_Company", ["C1", "C2", "C3"].map((companyCode) => ({ companyCode, companyName: `COMPANY ${companyCode}` })), s);
  await put("Mas_Product", Array.from({ length: productCount }, (_, i) => ({ productCode: `PR${i}`, productName: `PRODUCT NUMBER ${String(i).padStart(3, "0")} 250 GM FAMILY PACK`, companyId: `C${(i % 3) + 1}`, group: `G${i % 9}`, category: `K${i % 5}`, basicUnit: "PCS", boxPack: 12, gst: 18 })), s);
  await put("Mas_Area", Array.from({ length: 40 }, (_, i) => ({ areaCode: `AR${i}`, areaName: `AREA ${i}` })), s);
  await put("Mas_Salesman", Array.from({ length: men }, (_, i) => ({ salesmanCode: `SM${i}`, salesmanName: `SALESMAN ${i}` })), s);
  await put("Mas_Account", Array.from({ length: customers }, (_, i) => ({ accountCode: `U${1000 + i}`, accountName: `${["AAI", "BALAJI", "CHETAN", "DATTA", "EKTA", "GANESH"][i % 6]} SUPER MARKET ${i} (SUKHSAGAR NAGAR)`, areaCode: `AR${i % 40}`, accountGroup: "SUNDRY DEBTORS" })), s);
  for (let day = 0; day < DAYS; day += 1) {
    const date = new Date(Date.UTC(2026, 3, 1 + day)).toISOString().slice(0, 10);
    await put("T_Sal_Header", Array.from({ length: perDay }, () => {
      bill += 1; const party = (bill * 7) % customers; let total = 0; let gross = 0; let tax = 0;
      const items = Array.from({ length: 5 }, (_, i) => {
        const qty = 1 + ((bill + i) % 9); const rate = 40 + ((bill * 13 + i * 7) % 900) / 10; const g = Math.round(qty * rate * 100) / 100; const gst = Math.round(g * 18) / 100; const cgst = Math.round(gst * 50) / 100; const sgst = Math.round((gst - cgst) * 100) / 100; const amount = Math.round((g + gst) * 100) / 100;
        total += Math.round(amount * 100); gross += Math.round(g * 100); tax += Math.round(gst * 100);
        const code = (bill * 5 + i * 3) % productCount;
        return { productCode: `PR${code}`, productName: `PRODUCT ${code}`, units: "PCS", batchNo: "B1", mrp: 250, boxPack: 12, qty, free: i === 0 ? 1 : 0, rate, grossAmt: g, tprAmt: 0, schemeAmt: 0, starAmt: 0, cdAmt: 0, taxable: g, cgst, sgst, igst: 0, commercialNet: g, amount, selectedBatch: { Batch: "B1", MRP: 250, PRate: rate - 5, SRate: rate, GDCode: "G1", Qty: 100 }, salesUnitBasis: { basicUnit: "PCS", rateBasis: "BASIC", factor: 1, basicQuantity: qty, basicRate: rate, freeBasicQuantity: i === 0 ? 1 : 0 } };
      });
      const net = Math.round(total / 100); const rounding = Math.round(net * 100 - total) / 100;
      return { ...old, CompanyCode: `C${(bill % 3) + 1}`, CompanyName: `COMPANY C${(bill % 3) + 1}`, AreaCode: `AR${party % 40}`, AreaName: `AREA ${party % 40}`, SalesmanCode: `SM${party % men}`, SalesmanName: `SALESMAN ${party % men}`, PartyCode: `U${1000 + party}`, PartyName: `${["AAI", "BALAJI", "CHETAN", "DATTA", "EKTA", "GANESH"][party % 6]} SUPER MARKET ${party} (SUKHSAGAR NAGAR)`, BillDate: date, BillSeries: "S", BillNo: bill, GrossAmount: gross / 100, TaxableValue: gross / 100, OriginalNetAmount: net, NetAmount: net, RoundingAmount: rounding, Rounding: rounding, items };
    }), s);
  }
  }
}

if (process.argv[1]?.endsWith("seed.mjs")) {
  const started = Date.now();
  const db = await connect(process.argv[2]);
  await seed(db);
  const sample = await db.collection("T_Sal_Header").findOne({ ...TENANTS.main, BillNo: 1, BillSeries: "S" }, { projection: { historicalSnapshot: 0 } });
  const note = await db.collection("T_CreditNote_Header").findOne({ ...TENANTS.main });
  if (process.argv[3]) console.log(JSON.stringify({ sample, note }, null, 1));
  console.log(`seeded in ${Date.now() - started}ms; bills`, await db.collection("T_Sal_Header").countDocuments());
  await mongoose.disconnect();
}
