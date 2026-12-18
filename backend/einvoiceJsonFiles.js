import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const einvoiceJsonDirectory = path.join(projectRoot, "TsEinvoiceJSon");
const authorizedWindowsDirectories = [
  "D:\\TS_Einvoice",
  "E:\\TS_Einvoice",
  "C:\\TS_Einvoice",
];

export const firstAuthorizedWritableGstDirectory = async () => {
  if (process.platform !== "win32") return einvoiceJsonDirectory;
  for (const directory of authorizedWindowsDirectories) {
    try {
      await mkdir(directory, { recursive: true });
      const probe = path.join(directory, `.gst-write-${randomUUID()}.probe`);
      await writeFile(probe, "ok", { flag: "wx" });
      const { unlink } = await import("node:fs/promises");
      await unlink(probe);
      return directory;
    } catch {
      // Try the next explicitly authorized Windows location.
    }
  }
  return einvoiceJsonDirectory;
};

export const validateEInvoicePayload = (payload) => {
  if (!Array.isArray(payload) || !payload.length || payload.length > 1000 ||
    payload.some((invoice) => !invoice || typeof invoice !== "object" ||
      !invoice.DocDtls?.No || !invoice.DocDtls?.Dt ||
      !invoice.SellerDtls?.Gstin || !invoice.BuyerDtls?.Gstin ||
      !Array.isArray(invoice.ItemList) || !invoice.ItemList.length)) {
    throw new Error("Select a valid E-Invoice JSON file containing at least one invoice.");
  }
  const gstinPattern = /^\d{2}[A-Z0-9]{13}$/;
  const datePattern = /^(0[1-9]|[12]\d|3[01])\/(0[1-9]|1[0-2])\/\d{4}$/;
  const close = (left, right) => Math.abs(Number(left || 0) - Number(right || 0)) <= 0.01;
  for (const invoice of payload) {
    const documentNumber = String(invoice.DocDtls.No).trim();
    const documentDate = String(invoice.DocDtls.Dt).trim();
    const sellerGstin = String(invoice.SellerDtls.Gstin).trim().toUpperCase();
    const buyerGstin = String(invoice.BuyerDtls.Gstin).trim().toUpperCase();
    if (!documentNumber || !datePattern.test(documentDate)) {
      throw new Error("E-Invoice JSON contains an invalid document number or date.");
    }
    if (!gstinPattern.test(sellerGstin) || !gstinPattern.test(buyerGstin)) {
      throw new Error("E-Invoice JSON contains an invalid seller or buyer GSTIN.");
    }
    for (const [index, item] of invoice.ItemList.entries()) {
      if (!item || typeof item !== "object") throw new Error(`E-Invoice item ${index + 1} is invalid.`);
      const hsn = String(item.HsnCd || "").trim();
      if (!/^\d{4,8}$/.test(hsn)) throw new Error(`E-Invoice item ${index + 1} contains an invalid HSN code.`);
      if (!String(item.PrdDesc || "").trim()) throw new Error(`E-Invoice item ${index + 1} contains no product description.`);
    }
    if (invoice.ValDtls && typeof invoice.ValDtls === "object") {
      const itemAssessed = invoice.ItemList.reduce((total, item) => total + Number(item.AssAmt || 0), 0);
      const itemCgst = invoice.ItemList.reduce((total, item) => total + Number(item.CgstAmt || 0), 0);
      const itemSgst = invoice.ItemList.reduce((total, item) => total + Number(item.SgstAmt || 0), 0);
      const itemIgst = invoice.ItemList.reduce((total, item) => total + Number(item.IgstAmt || 0), 0);
      if (!close(itemAssessed, invoice.ValDtls.AssVal) ||
          !close(itemCgst, invoice.ValDtls.CgstVal) ||
          !close(itemSgst, invoice.ValDtls.SgstVal) ||
          !close(itemIgst, invoice.ValDtls.IgstVal)) {
        throw new Error("E-Invoice item and invoice tax totals do not reconcile.");
      }
    }
  }
  return payload;
};

export async function saveEInvoiceJson({ payload, firmId }) {
  validateEInvoicePayload(payload);
  const safeFirmId = String(firmId || "firm").replace(/[^a-zA-Z0-9_-]/g, "_");
  const fileName = `E-InvoiceJSON_${safeFirmId}_${new Date().toISOString().replace(/[:.]/g, "-")}_${randomUUID().slice(0, 8)}.json`;
  const directory = await firstAuthorizedWritableGstDirectory();
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, fileName), `${JSON.stringify(payload, null, 2)}\n`, { flag: "wx" });
  return { fileName, folder: process.platform === "win32" ? path.basename(directory) : "TsEinvoiceJSon", count: payload.length, directory };
}
