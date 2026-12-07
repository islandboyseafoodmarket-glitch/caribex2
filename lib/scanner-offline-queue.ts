export type QueuedScannerOperation = {
  operation_id: string;
  shipment_id: string;
  next_key: string;
  expected_customer_id?: string | null;
  queued_at: string;
};

const DB_NAME = "caribex-scanner-queue";
const STORE_NAME = "workflow-operations";

function openQueue(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !window.indexedDB) return reject(new Error("Offline queue is unavailable in this browser"));
    const request = window.indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME, { keyPath: "operation_id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Unable to open offline queue"));
  });
}

export async function queueScannerOperation(operation: QueuedScannerOperation) {
  const db = await openQueue();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).put(operation);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error("Unable to queue scanner operation"));
  });
  db.close();
}

export async function listScannerOperations() {
  const db = await openQueue();
  const operations = await new Promise<QueuedScannerOperation[]>((resolve, reject) => {
    const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll();
    request.onsuccess = () => resolve((request.result || []) as QueuedScannerOperation[]);
    request.onerror = () => reject(request.error || new Error("Unable to read offline queue"));
  });
  db.close();
  return operations.sort((a, b) => a.queued_at.localeCompare(b.queued_at));
}

export async function removeScannerOperation(operationId: string) {
  const db = await openQueue();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).delete(operationId);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error("Unable to remove queued scanner operation"));
  });
  db.close();
}
