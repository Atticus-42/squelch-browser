import { Readable } from "node:stream";

// Fetch for the updater, made of Electron's net.request. Electron's net.fetch follows redirects without
// saying where the answer came from (response.url is always empty), so the updater, which only accepts
// answers from GitHub's own hosts, refused every update. Here each redirect is shown to mayFollow
// before anything is sent there, and response.url is the address that really answered.
const MAX_REDIRECTS = 5;
const WITHOUT_BODY = new Set([204, 205, 304]);

export function createReleaseFetch(request) {
  return (url, { signal, headers = {}, mayFollow = () => true } = {}) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const call = request({ url, method: "GET", redirect: "manual", credentials: "omit", cache: "no-store" });
    for (const [name, value] of Object.entries(headers)) call.setHeader(name, value);
    let current = url;
    let redirects = 0;
    let incoming = null;
    const stop = error => {
      reject(error); // nothing happens if the answer has already begun: its body ends with the error instead
      incoming?.destroy(error);
      call.abort();
    };
    const aborted = () => stop(signal.reason);
    signal?.addEventListener("abort", aborted, { once: true });
    call.on("redirect", (_status, _method, to) => {
      if (++redirects > MAX_REDIRECTS) return stop(new Error("Too many redirects"));
      if (!mayFollow(to)) return stop(Object.assign(new Error("Redirect refused"), { code: "redirect" }));
      current = to;
      call.followRedirect();
    });
    call.on("error", error => stop(error));
    call.on("response", message => {
      incoming = message;
      message.on("error", () => {}); // the reader of the body gets it
      const headers = new Headers();
      for (const [name, value] of Object.entries(message.headers)) headers.set(name, [value].flat().join(", "));
      // Read to its end, given up or cancelled: the timer no longer matters and the connection closes.
      message.once("close", () => { signal?.removeEventListener("abort", aborted); call.abort(); });
      try {
        const response = new Response(WITHOUT_BODY.has(message.statusCode) ? null : Readable.toWeb(message), { status: message.statusCode, headers });
        Object.defineProperty(response, "url", { value: current });
        resolve(response);
      } catch (error) {
        stop(error); // a status no Response can have
      }
    });
    call.end();
  });
}
