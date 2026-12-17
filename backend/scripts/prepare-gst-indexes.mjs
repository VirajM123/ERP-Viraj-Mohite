import mongoose from "mongoose";

const definitions = [
  {
    collection: "GST_Operations",
    name: "gst_operations_tenant_operation_unique",
    key: { distributorId: 1, firmId: 1, operationId: 1 },
    options: { unique: true, name: "gst_operations_tenant_operation_unique" },
  },
  {
    collection: "GST_Operations",
    name: "gst_operations_tenant_document_lookup",
    key: { distributorId: 1, firmId: 1, invoiceIdentity: 1, documentType: 1, operationType: 1, environment: 1 },
    options: { name: "gst_operations_tenant_document_lookup" },
  },
  {
    collection: "GST_Results",
    name: "gst_results_tenant_invoice_document_unique",
    key: { distributorId: 1, firmId: 1, invoiceIdentity: 1, documentType: 1, sellerGstin: 1 },
    options: { unique: true, sparse: true, name: "gst_results_tenant_invoice_document_unique" },
  },
];

export async function inspectGstIndexes(connection) {
  const report = [];
  for (const definition of definitions) {
    const collection = connection.collection(definition.collection);
    const indexes = await collection.indexes();
    const existing = indexes.find((index) => index.name === definition.name);
    report.push({
      collection: definition.collection,
      index: definition.name,
      key: definition.key,
      action: existing ? "EXISTS" : "WOULD_CREATE",
      existing: existing || null,
    });
  }
  return report;
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.log(JSON.stringify({ success: true, dryRun: true, message: "Set MONGODB_URI to inspect; no database writes were performed.", report: [] }, null, 2));
    process.exit(0);
  }
  await mongoose.connect(uri);
  const report = await inspectGstIndexes(mongoose.connection);
  await mongoose.disconnect();
  console.log(JSON.stringify({ success: true, dryRun: true, message: "Inspection only; no indexes or records were changed.", report }, null, 2));
}

const isDirectRun = process.argv[1] && new URL(import.meta.url).pathname === new URL(`file://${process.argv[1]}`).pathname;
if (isDirectRun) main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
