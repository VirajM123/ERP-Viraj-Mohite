import test from "node:test";
import assert from "node:assert/strict";
import { readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { einvoiceJsonDirectory, firstAuthorizedWritableGstDirectory, saveEInvoiceJson, validateEInvoicePayload } from "../einvoiceJsonFiles.js";

const invoice = {
  DocDtls: { No: "INV1", Dt: "02/10/2026" },
  SellerDtls: { Gstin: "27ABCDE1234F1Z5" },
  BuyerDtls: { Gstin: "27ABCDE1234F1Z5" },
  ItemList: [{ HsnCd: "1234", PrdDesc: "Synthetic item" }],
};

test("E-Invoice JSON is saved in TsEinvoiceJSon without changing its payload", async () => {
  const payload = [invoice];
  const { fileName, folder, count, directory } = await saveEInvoiceJson({ payload, firmId: "FIRM-1" });
  const savedPath = path.join(directory, fileName);
  try {
    assert.equal(folder, process.platform === "win32" ? "TS_Einvoice" : "TsEinvoiceJSon");
    assert.equal(count, 1);
    assert.ok(fileName.startsWith("E-InvoiceJSON_FIRM-1_"));
    assert.deepEqual(JSON.parse(await readFile(savedPath, "utf8")), payload);
  } finally {
    await unlink(savedPath);
  }
});

test("Windows GST directory resolution selects a writable authorized location", async () => {
  const directory = await firstAuthorizedWritableGstDirectory();
  assert.ok(typeof directory === "string" && directory.length > 0);
  if (process.platform === "win32") {
    assert.ok(["D:\\TS_Einvoice", "E:\\TS_Einvoice", "C:\\TS_Einvoice", einvoiceJsonDirectory].includes(directory));
  } else {
    assert.equal(directory, einvoiceJsonDirectory);
  }
});

test("E-Invoice JSON rejects empty or malformed invoice lists", () => {
  assert.throws(() => validateEInvoicePayload([]), /valid E-Invoice JSON/);
  assert.throws(() => validateEInvoicePayload([{ DocDtls: { No: "INV1" } }]), /valid E-Invoice JSON/);
});

test("E-Invoice JSON rejects invalid GSTIN, date, HSN and reconciled totals", () => {
  const valid = {
    DocDtls: { No: "INV1", Dt: "02/10/2026" },
    SellerDtls: { Gstin: "27ABCDE1234F1Z5" },
    BuyerDtls: { Gstin: "29ABCDE1234F1Z5" },
    ItemList: [{ HsnCd: "1001", PrdDesc: "Item", AssAmt: 100, CgstAmt: 9, SgstAmt: 9, IgstAmt: 0, TotItemVal: 118 }],
    ValDtls: { AssVal: 100, CgstVal: 9, SgstVal: 9, IgstVal: 0, TotInvVal: 118 },
  };
  assert.doesNotThrow(() => validateEInvoicePayload([valid]));
  assert.throws(() => validateEInvoicePayload([{ ...valid, DocDtls: { No: "INV1", Dt: "2026-10-02" } }]), /invalid document number or date/);
  assert.throws(() => validateEInvoicePayload([{ ...valid, SellerDtls: { Gstin: "INVALID" } }]), /invalid seller or buyer GSTIN/);
  assert.throws(() => validateEInvoicePayload([{ ...valid, ItemList: [{ ...valid.ItemList[0], HsnCd: "ABC" }] }]), /invalid HSN/);
  assert.throws(() => validateEInvoicePayload([{ ...valid, ValDtls: { ...valid.ValDtls, AssVal: 200 } }]), /tax totals do not reconcile/);
});
