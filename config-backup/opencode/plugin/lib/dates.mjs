const TAG_RE = /(?:^|\s)(@[A-Za-z][\w-]*(?:\([^)]*\))?)/g;
const TAG_SHAPE = /^@([A-Za-z][\w-]*)(?:\(([^)]*)\))?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const WEEKDAYS = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  thur: 4,
  thurs: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
};

const WEEKDAY_PATTERN = Object.keys(WEEKDAYS)
  .sort((a, b) => b.length - a.length)
  .join("|");

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date, amount) {
  const next = new Date(date);
  next.setDate(next.getDate() + amount);
  return next;
}

function addMonths(date, amount) {
  const next = new Date(date);
  const day = next.getDate();
  next.setDate(1);
  next.setMonth(next.getMonth() + amount);
  const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
  next.setDate(Math.min(day, lastDay));
  return next;
}

function addYears(date, amount) {
  return addMonths(date, amount * 12);
}

function formatDate(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function nextWeekday(base, name, strict) {
  const weekday = WEEKDAYS[name.toLowerCase()];
  if (weekday === undefined) return null;
  let delta = (weekday - base.getDay() + 7) % 7;
  if (strict && delta === 0) delta = 7;
  return addDays(base, delta);
}

function endOfWeek(base) {
  const delta = (5 - base.getDay() + 7) % 7;
  return addDays(base, delta);
}

function endOfMonth(base) {
  return new Date(base.getFullYear(), base.getMonth() + 1, 0);
}

const PATTERNS = [
  { re: /\btoday\b/gi, date: (match, base) => base },
  { re: /\btomorrow\b/gi, date: (match, base) => addDays(base, 1) },
  { re: /\byesterday\b/gi, date: (match, base) => addDays(base, -1) },
  { re: /\btonight\b/gi, date: (match, base) => base },
  { re: /\bnext\s+week\b/gi, date: (match, base) => addDays(base, 7) },
  { re: /\bnext\s+month\b/gi, date: (match, base) => addMonths(base, 1) },
  { re: /\bnext\s+year\b/gi, date: (match, base) => addYears(base, 1) },
  {
    re: /\bin\s+(\d+)\s+(days?|weeks?|months?|years?)\b/gi,
    date: (match, base) => {
      const amount = Number(match[1]);
      const unit = match[2].toLowerCase();
      if (unit.startsWith("day")) return addDays(base, amount);
      if (unit.startsWith("week")) return addDays(base, amount * 7);
      if (unit.startsWith("month")) return addMonths(base, amount);
      return addYears(base, amount);
    },
  },
  {
    re: new RegExp(`\\bnext\\s+(${WEEKDAY_PATTERN})\\b`, "gi"),
    date: (match, base) => nextWeekday(base, match[1], true),
  },
  {
    re: new RegExp(`\\bthis\\s+(${WEEKDAY_PATTERN})\\b`, "gi"),
    date: (match, base) => nextWeekday(base, match[1], false),
  },
  {
    re: new RegExp(`\\bon\\s+(${WEEKDAY_PATTERN})\\b`, "gi"),
    date: (match, base) => nextWeekday(base, match[1], false),
  },
  { re: /\bend\s+of\s+week\b/gi, date: (match, base) => endOfWeek(base) },
  { re: /\bend\s+of\s+month\b/gi, date: (match, base) => endOfMonth(base) },
];

function tagSpans(text) {
  const spans = [];
  for (const match of text.matchAll(TAG_RE)) {
    const raw = match[1];
    const start = match.index + (match[0].length - raw.length);
    spans.push([start, start + raw.length]);
  }
  return spans;
}

function findDateMatches(text, base, spans = []) {
  const candidates = [];
  for (const pattern of PATTERNS) {
    const regex = new RegExp(pattern.re.source, pattern.re.flags);
    for (const match of text.matchAll(regex)) {
      if (!match[0]) continue;
      const start = match.index;
      const end = start + match[0].length;
      if (spans.some(([spanStart, spanEnd]) => start < spanEnd && end > spanStart)) {
        continue;
      }
      const date = pattern.date(match, base);
      if (!date) continue;
      candidates.push({ start, end, date: formatDate(date) });
    }
  }
  candidates.sort(
    (a, b) => a.start - b.start || b.end - b.start - (a.end - a.start),
  );
  const chosen = [];
  for (const candidate of candidates) {
    if (
      chosen.some(
        (existing) =>
          candidate.start < existing.end && candidate.end > existing.start,
      )
    ) {
      continue;
    }
    chosen.push(candidate);
  }
  return chosen;
}

function resolveDateText(text, base) {
  const trimmed = String(text ?? "").trim();
  if (trimmed === "") return null;
  const matches = findDateMatches(trimmed, base);
  const full = matches.find(
    (match) => match.start === 0 && match.end === trimmed.length,
  );
  return full ? full.date : null;
}

function resolveTagDate(tag, base) {
  const match = String(tag).match(TAG_SHAPE);
  if (!match) return null;
  const name = match[1].toLowerCase();
  const value = match[2];
  if (name === "due" && value !== undefined) {
    if (ISO_DATE.test(value.trim())) return { date: value.trim() };
    const date = resolveDateText(value, base);
    return date ? { date } : null;
  }
  if (value !== undefined) return null;
  if (name === "today") return null;
  const phrase = name.replace(/_/g, " ");
  const date = resolveDateText(phrase, base);
  return date ? { date } : null;
}

export function resolveDateKeywords({ title, tags = [], now = new Date() } = {}) {
  const base = startOfDay(now);
  let workingTitle = String(title ?? "");
  let workingTags = Array.isArray(tags) ? tags.map(String) : [];
  let explicit = null;

  workingTags = workingTags.map((tag) => {
    const resolved = resolveTagDate(tag, base);
    if (!resolved) return tag;
    if (!explicit) explicit = resolved.date;
    return `@due(${resolved.date})`;
  });

  const embedded = [...workingTitle.matchAll(TAG_RE)]
    .map((match) => {
      const raw = match[1];
      const start = match.index + (match[0].length - raw.length);
      return {
        start,
        end: start + raw.length,
        resolved: resolveTagDate(raw, base),
      };
    })
    .filter((entry) => entry.resolved)
    .sort((a, b) => b.start - a.start);

  for (const entry of embedded) {
    workingTitle =
      workingTitle.slice(0, entry.start) + workingTitle.slice(entry.end);
    if (!explicit) explicit = entry.resolved.date;
  }
  workingTitle = workingTitle.replace(/[ \t]{2,}/g, " ").trim();

  const matches = findDateMatches(workingTitle, base, tagSpans(workingTitle));
  let textDate = null;
  if (matches.length > 0) {
    textDate = matches[0].date;
    for (let i = matches.length - 1; i >= 0; i -= 1) {
      const match = matches[i];
      const replacement = i === 0 ? "" : match.date;
      workingTitle =
        workingTitle.slice(0, match.start) +
        replacement +
        workingTitle.slice(match.end);
    }
    workingTitle = workingTitle.replace(/[ \t]{2,}/g, " ").trim();
  }

  const due = explicit ?? textDate;
  if (due) {
    workingTags = workingTags.filter((tag) => !/^@due\(/i.test(tag));
    workingTags.push(`@due(${due})`);
    workingTitle = workingTitle
      .replace(/(^|\s)@due\([^)]*\)/gi, "$1")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
    if (workingTitle === "") workingTitle = `Due ${due}`;
  }

  return { title: workingTitle, tags: workingTags };
}
