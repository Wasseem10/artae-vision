import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openSessionDatabase, commitSessionWrite, readSessionRequest } from "./local-database";

function setup() {
  const db = { close: vi.fn(), onversionchange: null as null | (() => void) };
  const request = { result: db, error: new Error("Storage failed"),
    transaction: { abort: vi.fn() }, onsuccess: null as null | (() => void),
    onerror: null as null | (() => void), onblocked: null as null | (() => void),
    onupgradeneeded: null as null | (() => void) };
  vi.stubGlobal("indexedDB", { open: vi.fn(() => request) });
  return { request, db };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("rejects stalled setup at the deadline and closes a late connection", async () => {
  const { request, db } = setup();
  const result = openSessionDatabase();
  const rejection = expect(result).rejects.toThrow("Browser storage did not respond");
  vi.advanceTimersByTime(15000);
  await rejection;
  request.onsuccess!();
  expect(db.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("cancels the deadline after success and releases the connection on version change", async () => {
  const { request, db } = setup();
  const result = openSessionDatabase();
  vi.advanceTimersByTime(14999);
  request.onsuccess!();
  expect(await result).toBe(db);
  expect(vi.getTimerCount()).toBe(0);
  expect(db.close).not.toHaveBeenCalled();
  db.onversionchange!();
  expect(db.close).toHaveBeenCalledOnce();
});

it("rejects blocked setup immediately and aborts a deferred upgrade", async () => {
  const { request } = setup();
  const result = openSessionDatabase();
  const rejection = expect(result).rejects.toThrow("Close older Artae tabs");
  request.onblocked!();
  await rejection;
  request.onupgradeneeded!();
  expect(request.transaction.abort).toHaveBeenCalledOnce();
  request.onerror!();
  expect(vi.getTimerCount()).toBe(0);
});

it("does not upgrade storage when the open request has already timed out", async () => {
  const { request } = setup();
  const result = openSessionDatabase();
  const rejection = expect(result).rejects.toThrow("did not respond");
  vi.advanceTimersByTime(15000);
  await rejection;
  request.onupgradeneeded!();
  expect(request.transaction.abort).toHaveBeenCalledOnce();
});

it("cleans up the deadline on an open error and allows a fresh request", async () => {
  const { request } = setup();
  const result = openSessionDatabase();
  const rejection = expect(result).rejects.toThrow("Storage failed");
  request.onerror!();
  await rejection;
  expect(vi.getTimerCount()).toBe(0);
  const retry = openSessionDatabase();
  request.onsuccess!();
  await expect(retry).resolves.toBe(request.result);
  expect(vi.getTimerCount()).toBe(0);
});

function writeSetup() {
  const tx = { abort: vi.fn(), error: null as Error | null,
    oncomplete: null as null | (() => void), onabort: null as null | (() => void) };
  const db = { transaction: vi.fn(() => tx) } as unknown as IDBDatabase;
  return { tx, db };
}

it("aborts an unconfirmed write at the deadline and ignores late completion", async () => {
  const { tx, db } = writeSetup();
  const enqueue = vi.fn();
  const result = commitSessionWrite(db, enqueue);
  const rejection = expect(result).rejects.toThrow("did not confirm this save");
  vi.advanceTimersByTime(14999);
  expect(tx.abort).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  await rejection;
  expect(enqueue).toHaveBeenCalledWith(tx);
  expect(tx.abort).toHaveBeenCalledOnce();
  tx.oncomplete!(); tx.onabort!();
  await expect(result).rejects.toThrow("did not confirm this save");
  expect(vi.getTimerCount()).toBe(0);
});

it("acknowledges completion and removes the write deadline", async () => {
  const { tx, db } = writeSetup();
  const result = commitSessionWrite(db, () => {});
  tx.oncomplete!();
  await expect(result).resolves.toBeUndefined();
  vi.advanceTimersByTime(30000);
  expect(tx.abort).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("reports a transaction abort promptly and permits a fresh write", async () => {
  const { tx, db } = writeSetup();
  const result = commitSessionWrite(db, () => {});
  const rejection = expect(result).rejects.toThrow("quota");
  tx.error = new Error("quota"); tx.onabort!();
  await rejection;
  expect(vi.getTimerCount()).toBe(0);
  const retry = commitSessionWrite(db, () => {});
  tx.oncomplete!();
  await expect(retry).resolves.toBeUndefined();
});

it("aborts a partial enqueue when scheduling throws", async () => {
  const { tx, db } = writeSetup();
  await expect(commitSessionWrite(db, () => { throw new Error("clone failed"); })).rejects.toThrow("clone failed");
  expect(tx.abort).toHaveBeenCalledOnce();
  tx.oncomplete!();
  expect(vi.getTimerCount()).toBe(0);
});

it("still rejects if an already-finished transaction cannot be aborted", async () => {
  const { tx, db } = writeSetup();
  tx.abort.mockImplementation(() => { throw new Error("already committed"); });
  const result = commitSessionWrite(db, () => {});
  const rejection = expect(result).rejects.toThrow("check history");
  vi.advanceTimersByTime(15000);
  await rejection;
  tx.oncomplete!();
  expect(vi.getTimerCount()).toBe(0);
});

it("rejects transaction creation errors without leaving a timer", async () => {
  const { db } = writeSetup();
  vi.mocked(db.transaction).mockImplementation(() => { throw new Error("connection closed"); });
  await expect(commitSessionWrite(db, () => {})).rejects.toThrow("connection closed");
  expect(vi.getTimerCount()).toBe(0);
});

function readSetup() {
  const tx = Object.assign(new EventTarget(), { mode: "readonly", error: null as Error | null, abort: vi.fn() });
  const request = { transaction: tx, result: "stored value", error: null,
    onsuccess: null, onerror: null } as unknown as IDBRequest<string>;
  return { tx, request };
}

it("returns a timely read and removes its deadline", async () => {
  const { tx, request } = readSetup();
  const result = readSessionRequest(request);
  vi.advanceTimersByTime(14999);
  request.onsuccess!(new Event("success"));
  await expect(result).resolves.toBe("stored value");
  vi.advanceTimersByTime(30000);
  expect(tx.abort).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("times out a queued read and ignores a late result even if abort throws", async () => {
  const { tx, request } = readSetup();
  tx.abort.mockImplementation(() => { throw new Error("already finished"); });
  const result = readSessionRequest(request);
  const rejection = expect(result).rejects.toThrow("history did not respond");
  vi.advanceTimersByTime(15000);
  await rejection;
  expect(tx.abort).toHaveBeenCalledOnce();
  request.onsuccess!(new Event("success"));
  await expect(result).rejects.toThrow("history did not respond");
  expect(vi.getTimerCount()).toBe(0);
});

it("rejects every pending read when their shared transaction aborts", async () => {
  const { tx, request } = readSetup();
  const other = { ...request } as IDBRequest<string>;
  const first = readSessionRequest(request), second = readSessionRequest(other);
  const checks = [expect(first).rejects.toThrow("read was cancelled"), expect(second).rejects.toThrow("read was cancelled")];
  tx.dispatchEvent(new Event("abort"));
  await Promise.all(checks);
  expect(vi.getTimerCount()).toBe(0);
});

it("cleans up a read error and allows a new request", async () => {
  const { request } = readSetup();
  const result = readSessionRequest(request);
  const rejection = expect(result).rejects.toThrow("could not be read");
  request.onerror!(new Event("error"));
  await rejection;
  expect(vi.getTimerCount()).toBe(0);
  const next = readSetup();
  const retry = readSessionRequest(next.request);
  next.request.onsuccess!(new Event("success"));
  await expect(retry).resolves.toBe("stored value");
});

it("never attaches a read deadline to a write transaction", async () => {
  const { tx, request } = readSetup();
  tx.mode = "readwrite";
  await expect(readSessionRequest(request)).rejects.toThrow("read-only transaction");
  vi.advanceTimersByTime(30000);
  expect(tx.abort).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("rejects inaccessible request results instead of leaving an unsettled read", async () => {
  const { request } = readSetup();
  Object.defineProperty(request, "result", { get() { throw new Error("result unavailable"); } });
  const result = readSessionRequest(request);
  const rejection = expect(result).rejects.toThrow("result unavailable");
  request.onsuccess!(new Event("success"));
  await rejection;
  expect(vi.getTimerCount()).toBe(0);
});
