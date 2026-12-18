const DATABASE_NAME = "erp-gst-file-access";
const STORE_NAME = "directory-handles";

const openDatabase = () => new Promise((resolve, reject) => {
  if (!("indexedDB" in window)) {
    reject(new Error("Remembered folder access is not supported by this browser."));
    return;
  }
  const request = indexedDB.open(DATABASE_NAME, 1);
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains(STORE_NAME)) {
      request.result.createObjectStore(STORE_NAME);
    }
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error || new Error("Folder storage could not be opened."));
});

const handleKey = ({ distributorId, firmId, userId }) =>
  `gst:${encodeURIComponent(distributorId || "")}:${encodeURIComponent(firmId || "")}:${encodeURIComponent(userId || "")}`;

export const safeGstFilename = (value, fallback = "GST_DOCUMENT") => {
  const safe = String(value || "")
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "_")
    .replace(/^\.+/, "")
    .replace(/\s+/g, "_")
    .slice(0, 120);
  return safe || fallback;
};

export const selectGstSaveFolder = async ({ distributorId, firmId, userId }) => {
  if (typeof window.showDirectoryPicker !== "function") {
    throw new Error("Folder selection is not supported by this browser. Normal browser download will be used.");
  }
  const handle = await window.showDirectoryPicker({ mode: "readwrite", id: handleKey({ distributorId, firmId, userId }) });
  const db = await openDatabase();
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put(handle, handleKey({ distributorId, firmId, userId }));
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error("The selected folder could not be remembered."));
  });
  db.close();
  return handle;
};

export const restoreGstSaveFolder = async ({ distributorId, firmId, userId }) => {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(handleKey({ distributorId, firmId, userId }));
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error("The remembered folder could not be loaded."));
    });
  } finally {
    db.close();
  }
};

export const ensureGstDirectoryPermission = async (handle) => {
  if (!handle) return false;
  if (typeof handle.queryPermission !== "function" || typeof handle.requestPermission !== "function") return false;
  let permission = await handle.queryPermission({ mode: "readwrite" });
  if (permission !== "granted") {
    permission = await handle.requestPermission({ mode: "readwrite" });
  }
  return permission === "granted";
};

export const writeGstJsonFile = async ({
  directoryHandle,
  firmCode,
  date,
  documentFolder,
  fileName,
  payload,
}) => {
  if (!directoryHandle) return false;
  const granted = await ensureGstDirectoryPermission(directoryHandle);
  if (!granted) return false;
  const safeFirm = safeGstFilename(firmCode, "FIRM");
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date)) ? date : "UNKNOWN_DATE";
  const rootHandle = String(directoryHandle.name || "").toLowerCase() === "ts_einvoice"
    ? directoryHandle
    : await directoryHandle.getDirectoryHandle("TS_Einvoice", { create: true });
  const firmHandle = await rootHandle.getDirectoryHandle(safeFirm, { create: true });
  const dateHandle = await firmHandle.getDirectoryHandle(safeDate, { create: true });
  const documentHandle = await dateHandle.getDirectoryHandle(safeGstFilename(documentFolder, "GST"), { create: true });
  const fileHandle = await documentHandle.getFileHandle(safeGstFilename(fileName), { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(`${JSON.stringify(payload, null, 2)}\n`);
  await writable.close();
  return true;
};

