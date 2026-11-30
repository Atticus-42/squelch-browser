// Fox's glue for the pdf.js viewer (not part of pdf.js). Fox fetches the PDF with the tab's own
// session and hands the bytes over with foxOpenPdf(); edits are saved with the viewer's Save
// button, which Fox's download manager handles.
"use strict";

document.addEventListener("webviewerloaded", () => {
  const options = window.PDFViewerApplicationOptions;
  // No sample document: Fox opens the real one as soon as it has the bytes.
  options.set("defaultUrl", "");
  // The editing tools people use in Edge and Firefox: highlight, draw, text, images, signatures.
  options.set("enableSignatureEditor", true);
  options.set("enableHighlightFloatingButton", true);
  options.set("enableComment", true);
  options.set("enableUpdatedAddImage", true);
  options.set("enableNewAltTextWhenAddingImage", false);
  options.set("enableAltTextModelDownload", false);
  options.set("disablePreferences", true);
  options.set("isEvalSupported", false);
  // pdf.js treats file:// as a foreign origin and falls back to parsing on the page's own thread;
  // a worker started here keeps big PDFs from freezing the tab.
  try {
    options.set("workerPort", new Worker(new URL("../build/pdf.worker.mjs", location.href), { type: "module" }));
  } catch {
    // pdf.js falls back to its main-thread worker.
  }
});

window.__foxPdfChunks = [];

// base64 chunks -> the PDF's bytes -> the viewer.
window.foxOpenPdf = async filename => {
  const binary = atob(window.__foxPdfChunks.join(""));
  window.__foxPdfChunks = [];
  const data = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) data[index] = binary.charCodeAt(index);
  const app = window.PDFViewerApplication;
  await app.initializedPromise;
  const name = /\.pdf$/iu.test(filename) ? filename : `${filename || "document"}.pdf`;
  await app.open({ data, filename: name });
  return true;
};

// For Fox: are there edits that haven't been saved?
window.foxPdfState = () => {
  const app = window.PDFViewerApplication;
  return {
    loaded: Boolean(app?.pdfDocument),
    pages: app?.pagesCount ?? 0,
    edited: Boolean(app?.pdfDocument?.annotationStorage?.size)
  };
};
