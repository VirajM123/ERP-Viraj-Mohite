export async function verifyLoadSelection({ bills, sales, scope, session }) {
  const reject = (message) => { throw Object.assign(new Error(message), { statusCode: 409 }); };
  const ids = bills.map(bill => String(bill.SalesBillId || "").trim());
  if (!ids.length || ids.some(id => !/^[a-f\d]{24}$/i.test(id))) reject("Select valid invoice identifiers.");
  if (new Set(ids.map(id => id.toLowerCase())).size !== ids.length) reject("An invoice can only be selected once.");
  const invoices = await sales.find({ ...scope, _id: { $in: ids } }).session(session).lean();
  const byId = new Map(invoices.map(invoice => [String(invoice._id), invoice]));
  return bills.map((bill, index) => {
    const invoice = byId.get(ids[index].toLowerCase());
    const hasLoadNumber = invoice?.LoadNo != null && Number(invoice.LoadNo) !== 0;
    const hasCancelledStatus = /^cancelled$/i.test(String(invoice?.BillStatus || "").trim());
    if (!invoice || invoice.isActive !== true || invoice.IsBillCancelled === true ||
        invoice.IsCancelled === true || hasCancelledStatus || invoice.IsLoaded === true || hasLoadNumber) {
      reject("A selected invoice is missing, cancelled or already loaded. Refresh the invoice selection.");
    }
    return { ...bill, SalesBillId: String(invoice._id), BillSeries: invoice.BillSeries, Series: invoice.BillSeries,
      BillNo: invoice.BillNo, BillDate: invoice.BillDate, PartyCode: invoice.PartyCode,
      PartyName: invoice.PartyName, SalesmanCode: invoice.SalesmanCode, SalesmanName: invoice.SalesmanName,
      AreaCode: invoice.AreaCode, AreaName: invoice.AreaName, BillType: invoice.BillType,
      Amount: Number(invoice.NetAmount ?? invoice.BillAmount ?? 0), items: invoice.items || [] };
  });
}
