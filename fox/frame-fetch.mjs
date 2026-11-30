// Downloads a stream through the page frame that played it. Some video servers only answer the
// player's own requests: they check the Origin header the player's frame sends and the cookies that
// belong to it inside that page, which a download made from outside the page doesn't carry. Fetching
// from inside the frame sends exactly what the player sends. When the frame is gone (the tab was
// closed or Squelch restarted), the normal download path is used instead.

// The fetch that runs in the frame, made the way players load streams: cookies only to the player's
// own site (asking for them cross-site would need the video server's explicit permission, which it
// rarely gives). The response comes back as base64, in pieces so large segments don't overflow
// the argument limit of String.fromCharCode.
export function frameFetchScript(url, headers = {}) {
  return `(async () => {
  const response = await fetch(${JSON.stringify(String(url))}, { credentials: "same-origin", headers: ${JSON.stringify(headers)} });
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(at, at + 0x8000));
  return { ok: response.ok, status: response.status, body: btoa(binary) };
})()`;
}

const plainHeaders = headers => Object.fromEntries(Object.entries(headers ?? {}).filter(([name, value]) => typeof name === "string" && typeof value === "string"));

// A fetch with the shape the download jobs use (ok, status, text(), arrayBuffer()).
export function frameFetcher({ getFrame, fallback }) {
  return async (url, options = {}) => {
    const frame = getFrame();
    if (!frame) return fallback(url, options);
    let result;
    try {
      result = await frame.executeJavaScript(frameFetchScript(url, plainHeaders(options.headers)));
    } catch {
      // The frame navigated away or the page blocked the request: try the normal way.
      return fallback(url, options);
    }
    if (options.signal?.aborted) throw Object.assign(new Error("Cancelled"), { name: "AbortError" });
    const bytes = Buffer.from(typeof result?.body === "string" ? result.body : "", "base64");
    return {
      ok: Boolean(result?.ok),
      status: Number(result?.status) || 0,
      headers: new Headers(),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
      text: async () => bytes.toString("utf8")
    };
  };
}
