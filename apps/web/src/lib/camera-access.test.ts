import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openCamera } from "./camera-access";

function pending() {
  let resolve!: (stream: MediaStream) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<MediaStream>((yes, no) => { resolve = yes; reject = no; });
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }];
  const stream = { getTracks: () => tracks } as unknown as MediaStream;
  return { request: vi.fn(() => promise), resolve, reject, stream, tracks };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("bounds unanswered permission and stops every late track", async () => {
  const p = pending(), controller = new AbortController();
  const result = openCamera(p.request, controller.signal);
  const rejected = expect(result).rejects.toThrow("Camera access timed out");
  await vi.advanceTimersByTimeAsync(30_000);
  await rejected;
  p.resolve(p.stream); await Promise.resolve();
  p.tracks.forEach(track => expect(track.stop).toHaveBeenCalledOnce());
  expect(vi.getTimerCount()).toBe(0);
});

it("cancels immediately and cleans up a late grant", async () => {
  const p = pending(), controller = new AbortController();
  const result = openCamera(p.request, controller.signal);
  const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
  controller.abort(); await rejected;
  p.resolve(p.stream); await Promise.resolve();
  p.tracks.forEach(track => expect(track.stop).toHaveBeenCalledOnce());
  expect(vi.getTimerCount()).toBe(0);
});

it("does not request permission if already cancelled", async () => {
  const p = pending(), controller = new AbortController(); controller.abort();
  await expect(openCamera(p.request, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(p.request).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("hands a timely grant to the caller and removes the abort handler", async () => {
  const p = pending(), controller = new AbortController();
  const result = openCamera(p.request, controller.signal);
  await vi.advanceTimersByTimeAsync(29_999);
  p.resolve(p.stream);
  expect(await result).toBe(p.stream);
  controller.abort(); await vi.advanceTimersByTimeAsync(30_000);
  p.tracks.forEach(track => expect(track.stop).not.toHaveBeenCalled());
  expect(vi.getTimerCount()).toBe(0);
});

it("preserves denial errors, including synchronous request failures", async () => {
  const error = new DOMException("Permission denied", "NotAllowedError");
  for (const request of [() => Promise.reject(error), () => { throw error; }]) {
    await expect(openCamera(request, new AbortController().signal)).rejects.toBe(error);
    expect(vi.getTimerCount()).toBe(0);
  }
});

it("consumes late rejection and isolates a fresh request from an old late grant", async () => {
  const old = pending(), cancelled = pending(), fresh = pending();
  const first = openCamera(old.request, new AbortController().signal);
  const failed = expect(first).rejects.toThrow("timed out");
  await vi.advanceTimersByTimeAsync(30_000); await failed;
  const controller = new AbortController();
  const second = openCamera(cancelled.request, controller.signal);
  const aborted = expect(second).rejects.toMatchObject({ name: "AbortError" });
  controller.abort(); await aborted;
  cancelled.reject(new Error("Late denial"));
  const retry = openCamera(fresh.request, new AbortController().signal);
  old.resolve(old.stream); fresh.resolve(fresh.stream);
  expect(await retry).toBe(fresh.stream);
  old.tracks.forEach(track => expect(track.stop).toHaveBeenCalledOnce());
  fresh.tracks.forEach(track => expect(track.stop).not.toHaveBeenCalled());
  expect(vi.getTimerCount()).toBe(0);
});
