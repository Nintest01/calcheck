// Offer / Store Window tickets (pure).
import { adfPlainText } from "../adf.js";
import { extractDate, timeOf } from "../dates.js";
import { parseRepeat } from "./extras.js";

// ===== v2.9 Offer / Store Window parser =====
// Label|value ticket where each program's date/duration/id is embedded as text:
//   "18 Aug 2025, duration 8d, prototype id: shop.valor"            (1 line)
//   "17 Sept 2026, duration 3d 23h 59m, program id: shop.gold.wk1"  (N lines)
//   Start Date="21 Sept 2026" / "Duration: 22d" / "Program ID: store.2.unlock" (split)
// Offer shops have no ev./tag. (store.* are offer items -> out of scope); Package
// Tags exist on KM Design but aren't given per-program in the ticket -> left blank.
export const DUR_RE = /duration:?\s*([0-9]+d(?:\s*[0-9]+h)?(?:\s*[0-9]+m)?|[0-9]+h(?:\s*[0-9]+m)?|[0-9]+m)/i;

export const PID_RE = /(?:programe?|prototype)\s*id\s*:\s*([a-z0-9._-]+)/ig;

export function parseOffer(rows, doc) {
  const warnings = ["Offer / Store Window ticket: checks Flag (compared with the ticket when it has a Flag row), the calendar's Tag on its first page (from \"Shard Target(s)\"), Date, Time, Duration, Repeat / Ends after (per program line) and Package Tags (when the ticket lists them). store.* items, Store Window (sw.*), prices and brackets are out of scope \u2014 verify manually."];
  let flag = "", calId = "", swId = "", calTag = "";
  const startLines = [], calCellLines = [], durCellLines = [], tagCellLines = [];
  rows.forEach(row => {
    if (row.length < 2) return;
    const label = row[0].text.toLowerCase().replace(/:$/, "").trim();
    const cell = row[1];
    if (label === "flag" && !flag) flag = (cell.lines[0] || "").trim();
    else if (label === "store window id" && !swId) swId = (cell.lines[0] || "").trim();
    // "Shard Target(s) | season1-m2": the Tag of the CALENDAR, checked on the calendar's first page (not on a program)
    else if (/^shard\s*targets?$/.test(label) && !calTag) { const v = cell.lines.map(x => x.trim()).filter(x => /^[a-z0-9][a-z0-9._-]*$/i.test(x)).join(", "); if (v) calTag = v; }   // several tags (one per line) -> all must be on the calendar
    else if (/^calendar(\s*id)?$/.test(label)) { const m = cell.lines.join(" ").match(/\bcal\.[a-z0-9._-]+/i); if (m && !calId) calId = m[0]; calCellLines.push(...cell.lines); }
    else if (label === "start date") startLines.push(...cell.lines);
    else if (label === "duration") durCellLines.push(...cell.lines);
    else if (/^(package\s*)?tags?(\s*ids?)?$/.test(label)) tagCellLines.push(...cell.lines);
  });

  const joinIdLines = ls => { const out = []; ls.forEach(l => { const t = (l || "").trim(); if (out.length && /(?:programe?|prototype)\s*id\s*:?$/i.test(out[out.length - 1]) && /^[a-z0-9][a-z0-9._-]*$/i.test(t)) out[out.length - 1] += " " + t; else if (out.length && /(?:programe?|prototype)\s*id\s*:?\s+[a-z0-9._-]+(?:[\s,]+[a-z0-9._-]+)*$/i.test(out[out.length - 1]) && /^[a-z0-9]+(?:\.[a-z0-9_-]+)+$/i.test(t)) out[out.length - 1] += " " + t; else out.push(t); }); return out; };
  const schedLines = joinIdLines(startLines).concat(joinIdLines(calCellLines)).concat(joinIdLines(durCellLines));
  const allText = schedLines.join(" \n ");
  let globalDate = ""; for (const ln of schedLines) { const d = extractDate(ln); if (d) { globalDate = d; break; } }
  if (!globalDate) globalDate = extractDate(adfPlainText(doc)); // last-resort: scan whole ticket
  let globalDur = ""; { const m = allText.match(DUR_RE); if (m) globalDur = m[1].trim(); }
  if (!globalDur && durCellLines.length) { const m = durCellLines.join(" ").match(/([0-9]+d(?:\s*[0-9]+h)?(?:\s*[0-9]+m)?|[0-9]+h(?:\s*[0-9]+m)?|[0-9]+m)/i); if (m) globalDur = m[1].trim(); }

  let globalTime = ""; for (const ln of schedLines) { const t = timeOf(ln); if (t) { globalTime = t; break; } }
  const tagRe = /\btag\.[a-z0-9._-]+/gi;
  const sharedTags = (tagCellLines.join(" ").match(tagRe) || []);
  const cases = [];
  schedLines.forEach(line => {
    let m; const re = new RegExp(PID_RE.source, "ig");
    const ids = [];
    while ((m = re.exec(line))) {
      ids.push(m[1]);
      const rest = line.slice(re.lastIndex); let x, tr = /^[\s,]*([a-z0-9][a-z0-9_-]*(?:\.[a-z0-9_-]+)+)/i, off = 0, tail = rest;
      while ((x = tail.match(tr))) { ids.push(x[1]); off += x[0].length; tail = rest.slice(off); }   // "Program id: a.b.c d.e.f" -> both
      re.lastIndex += off;
    }
    for (const progId of ids) {
      let date = extractDate(line) || globalDate;
      const time = timeOf(line) || globalTime;
      let dur = ""; const um = line.replace(/(\d)\s*days?\b/gi, "$1d").replace(/(\d)\s*(?:hours?|hrs?)\b/gi, "$1h").replace(/(\d)\s*(?:minutes?|mins?)\b/gi, "$1m").match(DUR_RE); if (um) dur = um[1].trim();
      if (!dur) dur = globalDur;
      // repeat belongs to THIS program line only (other lines are not repeat-checked)
      const rep = parseRepeat(line);
      // package tags: this line's own tag.* ids, else a shared "Package Tags" row;
      // none in the ticket -> report KM's value as a Note (not checked)
      const lineTags = line.match(tagRe) || [];
      const tags = Array.from(new Set(lineTags.length ? lineTags : sharedTags)).join(", ");
      cases.push({ calId, progId, flag, flagCmp: !!flag, event: "", tags, date, time, pre: "", dur, post: "",
        repeatEvery: rep ? rep.repeatEvery : null, endsAfter: rep ? rep.endsAfter : null,
        noteKmTags: !tags, _glued: [], _evProto: [], _evTags: [] });
    }
  });

  // "Shard Target" -> one CAL row: open the calendar and compare the Tag on its first page
  const calRow = () => ({ calCheck: true, flagCmp: false, calId, progId: calId, flag: "", expTag: calTag, bracket: "",
    evExpected: [], evStrict: false, evProgs: [], dataErrors: [], event: "", tags: "", date: "", time: "", pre: "", dur: "", post: "", strictEmpty: [], _glued: [], _evProto: [], _evTags: [] });
  // 2+ Shard Targets and 2+ programs: each program has ITS OWN Shard Tag (checked on the program, no CAL row).
  // Link by keyword first (program id's last token inside the tag: key.onb <-> cal-onboarding, key.s2m1 <-> s2m1), else by order.
  const tagList = calTag ? calTag.split(/,\s*/) : [];
  if (tagList.length > 1 && cases.length > 1) {
    const key = c => c.progId.toLowerCase().split(".").pop(), flat = t => t.toLowerCase().replace(/[^a-z0-9]/g, "");
    const hit = c => tagList.filter(t => key(c).length > 1 && (flat(t).indexOf(key(c)) >= 0 || key(c).indexOf(flat(t)) >= 0));
    const byKey = cases.map(hit), used = byKey.map(h => h.length === 1 ? h[0] : "");
    const keywordOk = used.every(Boolean) && new Set(used).size === cases.length;
    if (keywordOk || tagList.length === cases.length) {
      cases.forEach((c, i) => { c.shardTokens = keywordOk ? used[i] : tagList[i]; });
      warnings.push("Shard Targets per program (" + (keywordOk ? "linked by keyword" : "linked by order") + "): " + cases.map(c => c.progId + " -> " + c.shardTokens).join(" | ") + " -- please confirm the pairing.");
      calTag = "";
    }
  }
  if (calTag && calId && cases.length) {
    cases.unshift(calRow());
  } else if (calTag && !calId) warnings.push("Shard Target \"" + calTag + "\" found but no Calendar ID \u2014 its Tag is not checked.");

  if (!cases.length && (calId || globalDate)) {   // no program id: fill what the ticket has, leave Program ID EMPTY (never the Calendar ID)
    const rep0 = parseRepeat(allText);
    cases.push({ calId, progId: "", flag, flagCmp: !!flag, event: "", tags: sharedTags.join(", "), date: globalDate, time: globalTime, pre: "", dur: globalDur, post: "",
      repeatEvery: rep0 ? rep0.repeatEvery : null, endsAfter: rep0 ? rep0.endsAfter : null, noteKmTags: !sharedTags.length, noProgram: true, calOnly: (calTag && calId) ? calRow() : null, _glued: [], _evProto: [], _evTags: [] });
    warnings.push("No 'program id:' / 'prototype id:' in the ticket \u2014 Program ID left empty, enter it manually" + (calTag && calId ? "; or check only the calendar's default page (Tag \"" + calTag + "\")." : "."));
  }
  else if (!cases.length) warnings.push("No 'program id:' / 'prototype id:' found in the ticket \u2014 enter Program ID manually.");
  else if (!cases.some(c => c.date)) warnings.push("Could not read a date from the ticket \u2014 enter Date manually.");
  if (!calId) warnings.push("Calendar ID not found \u2014 enter it manually.");
  return { cases, warnings, evProto: [] };
}
