import test from "node:test";
import assert from "node:assert/strict";

import { resolveDateKeywords } from "../lib/dates.mjs";

const NOW = new Date(2026, 10, 26, 12, 0); // Thursday, 2026-11-26

function resolve(title, tags = [], now = NOW) {
  return resolveDateKeywords({ title, tags, now });
}

test("resolves today, tomorrow, and yesterday", () => {
  assert.deepEqual(resolve("Call client tomorrow"), {
    title: "Call client",
    tags: ["@due(2026-11-27)"],
  });
  assert.deepEqual(resolve("Call client today"), {
    title: "Call client",
    tags: ["@due(2026-11-26)"],
  });
  assert.deepEqual(resolve("Call client yesterday"), {
    title: "Call client",
    tags: ["@due(2026-11-25)"],
  });
});

test("resolves next week, next month, and next year", () => {
  assert.deepEqual(resolve("Call client next week"), {
    title: "Call client",
    tags: ["@due(2026-12-03)"],
  });
  assert.deepEqual(resolve("Call client next month"), {
    title: "Call client",
    tags: ["@due(2026-12-26)"],
  });
  assert.deepEqual(resolve("Call client next year"), {
    title: "Call client",
    tags: ["@due(2027-11-26)"],
  });
});

test("resolves relative durations", () => {
  assert.deepEqual(resolve("Call client in 3 days"), {
    title: "Call client",
    tags: ["@due(2026-11-29)"],
  });
  assert.deepEqual(resolve("Call client in 2 weeks"), {
    title: "Call client",
    tags: ["@due(2026-12-10)"],
  });
  assert.deepEqual(resolve("Call client in 2 months"), {
    title: "Call client",
    tags: ["@due(2027-01-26)"],
  });
});

test("resolves weekdays and end-of-period phrases", () => {
  assert.deepEqual(resolve("Call client next Monday"), {
    title: "Call client",
    tags: ["@due(2026-11-30)"],
  });
  assert.deepEqual(resolve("Call client this Monday"), {
    title: "Call client",
    tags: ["@due(2026-11-30)"],
  });
  assert.deepEqual(resolve("Call client on Friday"), {
    title: "Call client",
    tags: ["@due(2026-11-27)"],
  });
  assert.deepEqual(resolve("Call client end of week"), {
    title: "Call client",
    tags: ["@due(2026-11-27)"],
  });
  assert.deepEqual(resolve("Call client end of month"), {
    title: "Call client",
    tags: ["@due(2026-11-30)"],
  });
});

test("clamps month-end arithmetic", () => {
  assert.deepEqual(
    resolve("Call client next month", [], new Date(2026, 0, 31, 12, 0)),
    { title: "Call client", tags: ["@due(2026-02-28)"] },
  );
});

test("resolves due tags and date-keyword tags", () => {
  assert.deepEqual(resolve("Call client @due(tomorrow)"), {
    title: "Call client",
    tags: ["@due(2026-11-27)"],
  });
  assert.deepEqual(resolve("Call client", ["@tomorrow"]), {
    title: "Call client",
    tags: ["@due(2026-11-27)"],
  });
  assert.deepEqual(resolve("Call client", ["@next_week"]), {
    title: "Call client",
    tags: ["@due(2026-12-03)"],
  });
  assert.deepEqual(resolve("Call client", ["@due(2026-12-01)"]), {
    title: "Call client",
    tags: ["@due(2026-12-01)"],
  });
});

test("leaves bare @today and non-date tags alone", () => {
  assert.deepEqual(resolve("Call client @today @high"), {
    title: "Call client @today @high",
    tags: [],
  });
});

test("explicit due tag beats a text date phrase", () => {
  assert.deepEqual(resolve("Call client tomorrow @due(2026-12-01)"), {
    title: "Call client",
    tags: ["@due(2026-12-01)"],
  });
});

test("multiple date phrases keep the first due and resolve the rest inline", () => {
  assert.deepEqual(resolve("Call client tomorrow or next week"), {
    title: "Call client or 2026-12-03",
    tags: ["@due(2026-11-27)"],
  });
});

test("a title made only of a date phrase gets a readable fallback", () => {
  assert.deepEqual(resolve("tomorrow"), {
    title: "Due 2026-11-27",
    tags: ["@due(2026-11-27)"],
  });
});

test("is case-insensitive and leaves text without dates unchanged", () => {
  assert.deepEqual(resolve("Call client TOMORROW"), {
    title: "Call client",
    tags: ["@due(2026-11-27)"],
  });
  assert.deepEqual(resolve("Call client @high"), {
    title: "Call client @high",
    tags: [],
  });
});

test("an existing @tomorrow tag resolves to @due", () => {
  assert.deepEqual(resolve("Call client", ["@tomorrow"], new Date(2026, 10, 27, 12, 0)), {
    title: "Call client",
    tags: ["@due(2026-11-28)"],
  });
});
