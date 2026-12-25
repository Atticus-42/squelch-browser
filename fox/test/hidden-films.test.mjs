import test from "node:test";
import assert from "node:assert/strict";
import { createHiddenFilms } from "../hidden-films.mjs";

test("a film finished or forgotten while details are hidden stays covered until they are shown", () => {
  const hiddenFilms = createHiddenFilms();
  let films = [{ url: "https://a.example/" }, { url: "https://b.example/" }];
  const now = hidden => hiddenFilms(hidden, () => films);
  assert.deepEqual(now(false), []);
  assert.deepEqual(now(true), ["https://a.example/", "https://b.example/"]);
  films = [{ url: "https://b.example/" }, { url: "https://c.example/" }];
  assert.deepEqual(now(true), ["https://a.example/", "https://b.example/", "https://c.example/"]);
  assert.deepEqual(now(false), []);
  assert.deepEqual(now(true), ["https://b.example/", "https://c.example/"]);
});
