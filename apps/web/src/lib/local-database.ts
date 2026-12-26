/** Bound connection setup only; transaction completion is handled by callers. */
export function openSessionDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("artae-browser-sessions", 2);
    let settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };
    const timer = setTimeout(() => fail(new Error(
      "Browser storage did not respond. Close other Artae tabs and retry.",
    )), 15000);
    open.onupgradeneeded = () => {
      // IndexedDB open requests cannot be cancelled. A rejected request must
      // not perform a deferred upgrade after another tab releases its lock.
      if (settled) { open.transaction?.abort(); return; }
      const db = open.result;
      const sessions = db.objectStoreNames.contains("sessions")
        ? open.transaction!.objectStore("sessions")
        : db.createObjectStore("sessions", { keyPath: "key" });
      if (!sessions.indexNames.contains("scope")) sessions.createIndex("scope", "scope");
      if (!db.objectStoreNames.contains("clips")) db.createObjectStore("clips", { keyPath: "key" });
    };
    open.onblocked = () => fail(new Error("Close older Artae tabs to upgrade recording storage, then reload."));
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      if (settled) { open.result.close(); return; }
      settled = true;
      clearTimeout(timer);
      open.result.onversionchange = () => open.result.close();
      resolve(open.result);
    };
  });
}

/** Enqueue writes synchronously and acknowledge only transaction completion.
 * Abort a queued/stalled transaction at the deadline; the caller owns the DB. */
export function commitSessionWrite(db: IDBDatabase, enqueue: (tx: IDBTransaction) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["sessions", "clips"], "readwrite");
    let settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };
    const abort = () => {
      try { tx.abort(); } catch { /* Completion may have happened before its callback was delivered. */ }
    };
    const timer = setTimeout(() => {
      fail(new Error("Browser storage did not confirm this save. Close other Artae tabs, check history, then retry."));
      abort();
    }, 15000);
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    tx.onabort = () => fail(tx.error ?? new Error("Browser storage cancelled this save. Please retry."));
    try { enqueue(tx); } catch (error) { fail(error); abort(); }
  });
}

/** Bound one read request, including time queued behind another connection. */
export function readSessionRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = request.transaction;
    if (!tx || tx.mode !== "readonly") {
      reject(new Error("History reads require a read-only transaction."));
      return;
    }
    let settled = false;
    const cleanup = () => { clearTimeout(timer); tx.removeEventListener("abort", onAbort); };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onAbort = () => fail(tx.error ?? new Error("Browser history read was cancelled. Please retry."));
    const timer = setTimeout(() => {
      fail(new Error("Browser history did not respond. Close other Artae tabs and retry."));
      try { tx.abort(); } catch { /* A finished transaction may have a delayed request callback. */ }
    }, 15000);
    tx.addEventListener("abort", onAbort);
    request.onerror = () => fail(request.error ?? new Error("Browser history could not be read."));
    request.onsuccess = () => {
      if (settled) return;
      try {
        const result = request.result;
        settled = true;
        cleanup();
        resolve(result);
      } catch (error) { fail(error); }
    };
  });
}
