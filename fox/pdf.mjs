// Which responses Squelch opens in its PDF editor (pdf.js), and how the viewer page names its document.

export const MAX_PDF_BYTES = 300 * 1024 * 1024;

const header = (headers, name) => {
  const entry = Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === name);
  const value = Array.isArray(entry?.[1]) ? entry[1][0] : entry?.[1];
  return typeof value === "string" ? value : "";
};

// A page load that answered with a PDF, and that the site didn't mark as a download.
export function isPdfResponse({ method = "GET", statusCode = 200, responseHeaders, url }) {
  if (method !== "GET" || statusCode < 200 || statusCode >= 300) return false;
  if (/^\s*attachment\b/iu.test(header(responseHeaders, "content-disposition"))) return false;
  const type = header(responseHeaders, "content-type").split(";")[0].trim().toLowerCase();
  if (type === "application/pdf" || type === "application/x-pdf") return true;
  // Some servers send PDFs as generic binary data; the address still says .pdf.
  if (type === "application/octet-stream" || type === "binary/octet-stream") {
    try {
      return new URL(url).pathname.toLowerCase().endsWith(".pdf");
    } catch {
      return false;
    }
  }
  return false;
}

// The viewer's address carries the PDF's address: viewer.html#src=<encoded url>.
export function viewerUrl(viewerPage, pdfUrl) {
  return `${viewerPage}#src=${encodeURIComponent(pdfUrl)}`;
}

export function pdfUrlFromViewer(viewerPage, address) {
  if (typeof address !== "string" || !address.startsWith(`${viewerPage}#src=`)) return null;
  try {
    const url = new URL(decodeURIComponent(address.slice(viewerPage.length + 5)));
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

// A file name for saving: from Content-Disposition's filename, else the address.
export function pdfFileName(url, disposition = "") {
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/iu.exec(disposition)?.[1];
  const plain = /filename\s*=\s*"?([^";]+)"?/iu.exec(disposition)?.[1];
  let name = "";
  try {
    name = star ? decodeURIComponent(star.trim().replace(/^"|"$/gu, "")) : plain?.trim() ?? "";
  } catch {
    name = plain?.trim() ?? "";
  }
  if (!name) {
    try {
      name = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? "");
    } catch {
      name = "";
    }
  }
  name = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/gu, "_").slice(0, 150) || "document";
  return /\.pdf$/iu.test(name) ? name : `${name}.pdf`;
}
