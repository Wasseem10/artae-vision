/** A permission prompt may never settle. Stop late streams after timeout/cancel. */
export function openCamera(
  request: () => Promise<MediaStream>,
  signal: AbortSignal,
  timeoutMs = 30_000,
): Promise<MediaStream> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Camera start cancelled", "AbortError"));
      return;
    }
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const abort = () => fail(new DOMException("Camera start cancelled", "AbortError"));
    const timer = setTimeout(() => fail(new Error(
      "Camera access timed out. Check your browser's camera permission, then start a new session or choose a sample video.",
    )), timeoutMs);
    signal.addEventListener("abort", abort, { once: true });
    try {
      request().then(stream => {
        if (settled) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        settled = true;
        cleanup();
        resolve(stream);
      }, fail);
    } catch (error) { fail(error); }
  });
}
