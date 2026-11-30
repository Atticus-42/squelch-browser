import test from "node:test";
import assert from "node:assert/strict";

import { isPdfResponse, pdfFileName, pdfUrlFromViewer, viewerUrl } from "../pdf.mjs";

const pdf = headers => ({ method: "GET", statusCode: 200, url: "https://example.com/files/report.pdf", responseHeaders: headers });

test("opens PDF page loads in the editor, but not downloads or failed requests", () => {
  assert.equal(isPdfResponse(pdf({ "Content-Type": ["application/pdf"] })), true);
  assert.equal(isPdfResponse(pdf({ "content-type": "application/pdf; charset=binary" })), true);
  assert.equal(isPdfResponse(pdf({ "Content-Type": ["application/octet-stream"] })), true, ".pdf address with a generic type");
  assert.equal(isPdfResponse({ ...pdf({ "Content-Type": ["application/octet-stream"] }), url: "https://example.com/file.bin" }), false);
  assert.equal(isPdfResponse(pdf({ "Content-Type": ["application/pdf"], "Content-Disposition": ["attachment; filename=r.pdf"] })), false, "the site asked for a download");
  assert.equal(isPdfResponse(pdf({ "Content-Type": ["application/pdf"], "Content-Disposition": ["inline; filename=r.pdf"] })), true);
  assert.equal(isPdfResponse({ ...pdf({ "Content-Type": ["application/pdf"] }), method: "POST" }), false);
  assert.equal(isPdfResponse({ ...pdf({ "Content-Type": ["application/pdf"] }), statusCode: 404 }), false);
  assert.equal(isPdfResponse(pdf({ "Content-Type": ["text/html"] })), false);
});

test("the viewer address carries the PDF address, and only web addresses come back out", () => {
  const page = "file:///C:/Fox/vendor/pdfjs/web/viewer.html";
  const address = viewerUrl(page, "https://example.com/a b.pdf?x=1#page=2");
  assert.equal(pdfUrlFromViewer(page, address), "https://example.com/a%20b.pdf?x=1#page=2");
  assert.equal(pdfUrlFromViewer(page, viewerUrl(page, "file:///C:/secret.pdf")), null);
  assert.equal(pdfUrlFromViewer(page, viewerUrl(page, "javascript:alert(1)")), null);
  assert.equal(pdfUrlFromViewer(page, "https://example.com/"), null);
});

test("names the saved file after the site's file name or the address", () => {
  assert.equal(pdfFileName("https://x.example/doc", 'inline; filename="Q3 report.pdf"'), "Q3 report.pdf");
  assert.equal(pdfFileName("https://x.example/doc", "attachment; filename*=UTF-8''Caf%C3%A9.pdf"), "Café.pdf");
  assert.equal(pdfFileName("https://x.example/files/My%20File.pdf?download=1"), "My File.pdf");
  assert.equal(pdfFileName("https://x.example/get?id=1"), "get.pdf");
  assert.equal(pdfFileName("https://x.example/"), "document.pdf");
  assert.equal(pdfFileName("https://x.example/a", 'inline; filename="..\\..\\evil:name"'), ".._.._evil_name.pdf");
});
