import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { sanitizeArticleHtml } from "../ui/reader-sanitize.mjs";

const { DOMParser } = new JSDOM("").window;

test("keeps article structure and safe links and images", () => {
  const body = sanitizeArticleHtml(`<h2 class="x" style="color:red">Title</h2>
    <p>Hello <a href="https://fox.example/a" onclick="steal()">link</a> <strong>bold</strong></p>
    <figure><img src="https://img.example/fox.jpg" alt="fox" onerror="x()"><figcaption>A fox</figcaption></figure>`, DOMParser);
  assert.equal(body.querySelector("h2").outerHTML, "<h2>Title</h2>");
  const link = body.querySelector("a");
  assert.equal(link.getAttribute("href"), "https://fox.example/a");
  assert.equal(link.getAttribute("onclick"), null);
  assert.equal(link.getAttribute("rel"), "noreferrer");
  assert.equal(body.querySelector("img").outerHTML, '<img src="https://img.example/fox.jpg" alt="fox">');
});

test("removes scripts, frames, forms, event handlers, and unsafe URLs", () => {
  const body = sanitizeArticleHtml(`<script>alert(1)</script><iframe src="https://x.example"></iframe>
    <form action="https://evil.example"><input name="p"></form><svg><script>alert(2)</script></svg>
    <p><a href="javascript:alert(3)">js</a><img src="javascript:alert(4)"><img src="data:image/svg+xml,<svg onload=alert(5)>">
    <img src="data:image/png;base64,iVBORw0KGgo="><custom-tag>kept text</custom-tag></p>`, DOMParser);
  const html = body.innerHTML;
  for (const bad of ["script", "iframe", "form", "input", "svg", "javascript:", "onload", "custom-tag", "image/svg"]) {
    assert.equal(html.includes(bad), false, `${bad} removed`);
  }
  assert.equal(body.querySelector("a").hasAttribute("href"), false);
  assert.equal(body.querySelectorAll("img").length, 1, "only the PNG data image stays");
  assert.match(html, /kept text/);
});
