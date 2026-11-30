import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as R from "../lib/remmynd.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sample = { title: "Demo day ✨", start: "2026-12-05 18:00", timeZone: "Asia/Kolkata", location: "https://lu.ma/demo", notes: "Bring a laptop", host: "zoof04", durationMinutes: 90 };

test("time zones: wall clock to UTC, including DST edges", () => {
  assert.equal(R.parseStart("2026-11-30 00:01", "America/Los_Angeles").toISOString(), "2026-11-30T08:01:00.000Z");
  assert.equal(R.parseStart("2026-11-30 13:31", "Asia/Kolkata").toISOString(), "2026-11-30T08:01:00.000Z");
  assert.equal(R.parseStart("2026-07-01 09:00", "Europe/London").toISOString(), "2026-07-01T08:00:00.000Z");
  assert.equal(R.parseStart("2026-03-08 03:30", "America/New_York").toISOString(), "2026-03-08T07:30:00.000Z");
  assert.equal(R.parseStart("2026-12-10T15:00Z").toISOString(), "2026-12-10T15:00:00.000Z");
  assert.throws(() => R.parseStart("next tuesday"), /Could not read/);
  assert.throws(() => R.parseStart("2026-12-01 10:00", "Mars/Olympus"), /Unknown time zone/);
});

test("links round-trip", () => {
  const link = R.createLink(sample);
  assert.match(link, /^https:\/\/remmynd\.space\/r\/[A-Za-z0-9_-]+$/);
  const back = R.decode(link);
  assert.equal(back.title, sample.title);
  assert.equal(back.start.toISOString(), "2026-12-05T12:30:00.000Z");
  assert.equal(back.durationMinutes, 90);
  assert.equal(back.location, sample.location);
  assert.equal(back.host, "zoof04");
  assert.equal(back.timeZone, "Asia/Kolkata");
  assert.equal(R.decode("https://remmynd.space/#not-a-reminder"), null);
  assert.equal(R.decode("https://remmynd.space/r/not-a-reminder"), null);
});

test("old links still decode", () => {
  // A 1.x link, exactly as published in the README.
  const old = R.decode("https://remmynd.space/#eyJ0IjoiRGVtbyBkYXkiLCJzIjoiaHRxc3UifQ");
  assert.equal(old.title, "Demo day");
  assert.equal(old.start.toISOString(), "2026-12-05T12:30:00.000Z");
  assert.equal(old.timeZone, "");
  // Every 1.x key, plus a key from some future version, which readers must ignore. Same payload in every form.
  const full = Buffer.from(JSON.stringify({ t: "Launch", s: "htqsu", d: 90, l: "Mumbai", n: "Bring a laptop", h: "zoof04", q: 1 })).toString("base64url");
  for (const link of ["https://remmynd.space/#" + full, full, "https://remmynd.space/r/" + full, "remmynd.space/r/" + full + "/"]) {
    const r = R.decode(link);
    assert.ok(r, link);
    assert.deepEqual([r.title, r.durationMinutes, r.location, r.notes, r.host], ["Launch", 90, "Mumbai", "Bring a laptop", "zoof04"], link);
  }
  // A zone the device doesn't know is dropped, not trusted.
  assert.equal(R.decode(Buffer.from(JSON.stringify({ t: "x", s: "htqsu", z: "Mars/Olympus" })).toString("base64url")).timeZone, "");
});

test("shared and private links", () => {
  const shared = R.createLink(sample), priv = R.createLink(sample, { private: true });
  assert.match(shared, /^https:\/\/remmynd\.space\/r\/[A-Za-z0-9_-]+$/);
  assert.match(priv, /^https:\/\/remmynd\.space\/#[A-Za-z0-9_-]+$/);
  assert.equal(shared.split("/r/")[1], priv.split("#")[1], "the same payload in both forms");
  assert.equal(R.toPath(sample), "/r/" + R.encode(sample));
  assert.equal(R.toPath(sample, { private: true }), "/#" + R.encode(sample));
  assert.equal(R.createLink(R.decode(shared)), shared, "decode then createLink gives the same link, zone included");
  assert.ok(R.createLink({ title: "x", start: 0 }, { base: "https://example.com/r", private: true }).startsWith("https://example.com/r/#"));
  assert.ok(R.createLink({ title: "x", start: 0 }, { base: "https://example.com/" }).startsWith("https://example.com/r/"));
  // z is the zone a local time was written in. An exact time on its own carries none.
  assert.equal(R.decode(R.createLink({ title: "x", start: "2026-12-05T18:00Z" })).timeZone, "");
  assert.equal(R.decode(R.createLink({ title: "x", start: "2026-12-05T18:00Z", timeZone: "Europe/London" })).timeZone, "Europe/London");
  assert.throws(() => R.createLink({ title: "x", start: 0, timeZone: "Mars/Olympus" }), /Unknown time zone/);
  // Calendar notes keep a private link private.
  assert.match(R.toICS(sample, { private: true }).replace(/\r\n /g, ""), /Reminder link: https:\/\/remmynd\.space\/#/);
  assert.match(R.toICS(sample).replace(/\r\n /g, ""), /Reminder link: https:\/\/remmynd\.space\/r\//);
  assert.match(decodeURIComponent(R.googleCalendarUrl(sample, { private: true })), /remmynd\.space\/#/);
  assert.match(decodeURIComponent(R.outlookUrl(sample, { private: true })), /remmynd\.space\/#/);
});

test("fromQuery reads hand-written links", () => {
  const q = R.fromQuery("https://remmynd.space/new?t=Demo+day&at=2026-12-05T18:00&tz=Asia/Kolkata&d=90&l=https://lu.ma/demo&n=Bring+a+laptop&h=zoof04");
  assert.deepEqual({ ...q, start: q.start.toISOString() }, { title: "Demo day", start: "2026-12-05T12:30:00.000Z", durationMinutes: 90, location: "https://lu.ma/demo", notes: "Bring a laptop", host: "zoof04", timeZone: "Asia/Kolkata" });
  assert.equal(R.decode(R.createLink(q)).title, "Demo day");
  const off = R.fromQuery({ t: "x", at: "2026-12-05T18:00+05:30" });
  assert.equal(off.start.toISOString(), "2026-12-05T12:30:00.000Z");
  assert.equal(off.timeZone, "", "an offset alone doesn't name a zone");
  assert.equal(R.fromQuery("t=x&at=2026-12-05T18:00Z").start.toISOString(), "2026-12-05T18:00:00.000Z");
  const device = R.fromQuery("t=x&at=2026-12-05T18:00", { timeZone: "America/New_York" });
  assert.equal(device.start.toISOString(), "2026-12-05T23:00:00.000Z");
  assert.equal(device.timeZone, "America/New_York");
  assert.equal(R.fromQuery(new URLSearchParams("t=x&at=2026-12-05T18:00&tz=UTC"), { timeZone: "America/New_York" }).start.toISOString(), "2026-12-05T18:00:00.000Z", "tz wins over the device zone");
  assert.equal(R.fromQuery("t=x&at=2026-12-05T18:00&tz=UTC&d=9999").durationMinutes, 60, "a length out of range falls back to an hour");
  // A web address written without https:// becomes a link, the same ones parse() reads; a place stays a place.
  const where = l => R.fromQuery("t=x&at=2026-12-05T18:00Z&l=" + encodeURIComponent(l)).location;
  for (const [l, want] of [["zoom.us/j/123", "https://zoom.us/j/123"], ["meet.google.com/abc-defg-hij", "https://meet.google.com/abc-defg-hij"], ["www.lu.ma/x", "https://www.lu.ma/x"], ["lu.ma", "https://lu.ma"],
    ["https://lu.ma/demo", "https://lu.ma/demo"], ["Mumbai", "Mumbai"], ["Room 4.2", "Room 4.2"], ["St. Mary Hall", "St. Mary Hall"], ["javascript:alert(1)", "javascript:alert(1)"]]) assert.equal(where(l), want, l);
  for (const l of ["zoom.us/j/123", "Demo day Fri 5pm meet.google.com/abc-defg-hij"]) assert.match(R.parse(l, { now: new Date("2026-11-10T12:00:00Z"), timeZone: "UTC" }).place, /^https:\/\//, "parse agrees: " + l);
  for (const bad of ["at=2026-12-05T18:00&tz=UTC", "t=x&tz=UTC", "t=x&at=tomorrow&tz=UTC", "t=x&at=2026-12-05&tz=UTC", "t=x&at=2026-12-05T18:00&tz=Mars/Base"]) {
    assert.equal(R.fromQuery(bad), null, bad);
  }
});

test("parse: one typed line becomes a reminder", () => {
  // Wednesday 11 November 2026, 10:00 in Kolkata.
  const now = new Date("2026-11-11T04:30:00Z"), timeZone = "Asia/Kolkata";
  const at = (d, h, mi = 0, mo = 11, y = 2026) => R.zonedTime(y, mo, d, h, mi, timeZone).toISOString();
  const cases = [
    // line, title, start, dur, place
    ["Demo day Fri 5pm zoom.us/j/123", "Demo day", at(13, 17), null, "https://zoom.us/j/123"],
    ["Call Mum tomorrow 7:30pm", "Call Mum", at(12, 19, 30), null],
    ["Rent due 1st", "Rent due", at(1, 9, 0, 12), null],
    ["Standup today 9:30am", "Standup", at(11, 9, 30), null],
    ["Gym tonight", "Gym", at(11, 20), null],
    ["Dinner tonight at 8", "Dinner", at(11, 20), null],
    ["Lunch at noon", "Lunch", at(11, 12), null],
    ["Pay bill midnight", "Pay bill", at(12, 0), null],
    ["Webinar 17:00", "Webinar", at(11, 17), null],
    ["Webinar 9:00", "Webinar", at(12, 9), null],
    ["Coffee in 2 hours", "Coffee", at(11, 12), null],
    ["Tea in 30 min", "Tea", at(11, 10, 30), null],
    ["Review in an hour", "Review", at(11, 11), null],
    ["Sync Fri 3pm for 30 min", "Sync", at(13, 15), 30],
    ["Workshop 13 Nov 2pm for 2 hours", "Workshop", at(13, 14), 120],
    ["Launch Nov 13", "Launch", at(13, 9), null],
    ["Party 13/11 7pm", "Party", at(13, 19), null],
    ["Meeting 11/13 10am", "Meeting", at(13, 10), null],
    ["Exam 2026-12-05", "Exam", at(5, 9, 0, 12), null],
    ["Exam 2026-12-05T14:30", "Exam", at(5, 14, 30, 12), null],
    ["Dentist next Friday 4pm", "Dentist", at(20, 16), null],
    ["Yoga next Monday", "Yoga", at(16, 9), null],
    ["Board call Monday 11am", "Board call", at(16, 11), null],
    ["Status Wed 5pm", "Status", at(11, 17), null],
    ["Status Wed 9am", "Status", at(18, 9), null],
    ["Coffee with Sam at Blue Tokai tomorrow 10am", "Coffee with Sam", at(12, 10), null, "Blue Tokai"],
    ["Book club at Sam's place", "Book club", null, null, "Sam's place"],
    ["Lunch at 1", "Lunch", at(11, 13), null],
    ["Gym at 7", "Gym", at(12, 7), null],
    ["Movie 5-7pm Sat", "Movie", at(14, 17), 120],
    ["Standup 17:00-17:15", "Standup", at(11, 17), 15],
    ["Release on the 20th", "Release", at(20, 9), null],
    ["New year party 31 Dec 9pm", "New year party", at(31, 21, 0, 12), null],
    ["Holiday Jan 2", "Holiday", at(2, 9, 0, 1, 2027), null],
    ["Call https://meet.google.com/abc-defg-hij at 6pm", "Call", at(11, 18), null, "https://meet.google.com/abc-defg-hij"],
    ["Live www.youtube.com/live tomorrow 8pm", "Live", at(12, 20), null, "https://www.youtube.com/live"],
    ["Lunch lu.ma tomorrow 1pm", "Lunch", at(12, 13), null, "https://lu.ma"],
    ["Just a title", "Just a title", null, null],
    ["", "", null, null],
    ["Deadline Fri midnight", "Deadline", at(14, 0), null],
    ["Run tomorrow morning", "Run", at(12, 9), null],
    ["Drinks Friday evening", "Drinks", at(13, 19), null],
    ["Picnic in the sun Sunday", "Picnic in the sun", at(15, 9), null],
    ["Train 6.45pm", "Train", at(11, 18, 45), null],
    ["Sale ends 5 p.m. tomorrow", "Sale ends", at(12, 17), null],
    ["Demo day - Fri 5pm", "Demo day", at(13, 17), null],
    ["Webinar 10am UTC", "Webinar", "2026-11-11T10:00:00.000Z", null],
    ["Fri 5pm", "", at(13, 17), null],
    ["Sat 5pm chores", "chores", at(14, 17), null],
    ["sat 5pm chores", "sat chores", at(11, 17), null],
    // A bare length, the "for" left out, as people write a short call (Short call).
    ["Call with Sam Tue 4pm 5 min", "Call with Sam", at(17, 16), 5],
    ["Standup tomorrow 9am 10 mins https://meet.google.com/abc-defg-hij", "Standup", at(12, 9), 10, "https://meet.google.com/abc-defg-hij"],
    ["Review 2 hours Fri 3pm", "Review", at(13, 15), 120],
    ["Yoga 1.5 hours Sat 7am", "Yoga", at(14, 7), 90],
    ["Webinar 17:00 90 minutes", "Webinar", at(11, 17), 90],
    ["Train 5 min late tomorrow 9am", "Train 5 min late", at(12, 9), null],
    ["Run 8m Sat 7am", "Run 8m", at(14, 7), null],
    ["Sync Fri 3pm for 30 min 10 min", "Sync 10 min", at(13, 15), 30]
  ];
  for (const [line, title, start, dur, place = ""] of cases) {
    const r = R.parse(line, { now, timeZone });
    assert.deepEqual([r.title, r.start && r.start.toISOString(), r.dur, r.place], [title, start, dur, place], JSON.stringify(line));
  }
  assert.ok(cases.length >= 40, "at least 40 cases");
  // On the 1st after 9:00, "the 1st" is next month's; the 31st skips months without one.
  const dec1 = new Date("2026-12-01T05:00:00Z");
  assert.equal(R.parse("Rent due 1st", { now: dec1, timeZone }).start.toISOString(), R.zonedTime(2027, 1, 1, 9, 0, timeZone).toISOString());
  assert.equal(R.parse("Pay 31st", { now: new Date("2027-04-02T05:00:00Z"), timeZone }).start.toISOString(), R.zonedTime(2027, 5, 31, 9, 0, timeZone).toISOString());
  const r = R.parse("Demo day Fri 5pm zoom.us/j/123", { now, timeZone });
  assert.deepEqual(r.tokens.map(t => [t.type, t.text]), [["place", "zoom.us/j/123"], ["date", "Fri"], ["time", "5pm"]]);
});

test("parse: spoken lines, as Talk will hear them (ADDENDUM-1, slice 2)", () => {
  // Wednesday 11 November 2026, 19:40 in Kolkata.
  const now = new Date("2026-11-11T14:10:00Z"), timeZone = "Asia/Kolkata";
  const lines = [
    // line, title, start (UTC), and the place or length where there is one
    // The 8 that failed on 2.0.1.
    ["remind me to call the bank tomorrow at 10 a.m.", "call the bank", "2026-11-12T04:30Z"],
    ["set a reminder for the product review on Monday at 3 p.m.", "the product review", "2026-11-16T09:30Z"],
    ["webinar next Friday at 5 o'clock", "webinar", "2026-11-20T11:30Z"],
    ["webinar next Friday 5 o'clock in the evening", "webinar", "2026-11-20T11:30Z"],
    ["movie night this Saturday 8 p.m. at Regal Cinema", "movie night", "2026-11-14T14:30Z", { place: "Regal Cinema" }],
    ["Demo day Friday five pm", "Demo day", "2026-11-13T11:30Z"],
    ["doctor appointment at quarter past 4 tomorrow", "doctor appointment", "2026-11-12T10:45Z"],
    ["yoga at half past six tomorrow morning", "yoga", "2026-11-12T01:00Z"],
    // The 18 that passed and must keep passing.
    ["Demo day Friday 5 p.m.", "Demo day", "2026-11-13T11:30Z"],
    ["Demo day Friday at 5 p.m.", "Demo day", "2026-11-13T11:30Z"],
    ["demo day on Friday at 5:30 p.m.", "demo day", "2026-11-13T12:00Z"],
    ["Dentist tomorrow at 4:00 p.m.", "Dentist", "2026-11-12T10:30Z"],
    ["dentist tomorrow 4 PM", "dentist", "2026-11-12T10:30Z"],
    ["call mom tonight at 9", "call mom", "2026-11-11T15:30Z"],
    ["team lunch day after tomorrow at 1 p.m.", "team lunch", "2026-11-13T07:30Z"],
    ["Flight to Delhi on the 21st of November at 6:15 a.m.", "Flight to Delhi", "2026-11-21T00:45Z"],
    ["flight to Delhi November 21st 6:15 a.m.", "flight to Delhi", "2026-11-21T00:45Z"],
    ["gym at 7 in the morning tomorrow", "gym", "2026-11-12T01:30Z"],
    ["standup at 9:30 tomorrow morning", "standup", "2026-11-12T04:00Z"],
    ["pay rent on 1st December", "pay rent", "2026-12-01T03:30Z"],
    ["meeting in 2 hours", "meeting", "2026-11-11T16:10Z"],
    ["meeting in half an hour", "meeting", "2026-11-11T14:40Z"],
    ["meeting in an hour", "meeting", "2026-11-11T15:10Z"],
    ["lunch at noon tomorrow", "lunch", "2026-11-12T06:30Z"],
    ["birthday party on 25 December at 7 p.m. for 2 hours", "birthday party", "2026-12-25T13:30Z", { dur: 120 }],
    ["call with Sam at 8 tonight", "call with Sam", "2026-11-11T14:30Z"]
  ];
  assert.equal(lines.length, 26);
  for (const [line, title, start, { place = "", dur = null } = {}] of lines) {
    const r = R.parse(line, { now, timeZone });
    assert.equal(r.title, title, line);
    assert.equal(r.start && r.start.toISOString(), new Date(start).toISOString(), line);
    assert.equal(r.place, place, line + ": place");
    assert.equal(r.dur, dur, line + ": length");
  }

  // What it took, one rule at a time.
  const p = line => R.parse(line, { now, timeZone });
  const local = d => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" }).format(d);
  // Lead-ins go at the start of a line only.
  for (const lead of ["remind me to", "remind me about", "remind me of", "remind me", "set a reminder for", "set a reminder to", "set a reminder about", "add a reminder for", "add a reminder to", "reminder for", "reminder to"]) {
    assert.equal(p(lead + " the launch Friday 5pm").title, "the launch", lead);
  }
  assert.equal(p("Ask Sam to remind me to stretch Friday 5pm").title, "Ask Sam to remind me to stretch", "not in the middle of a line");
  assert.equal(p("Reminders app review tomorrow 4pm").title, "Reminders app review");
  // o'clock belongs to the hour before it, however it's written.
  for (const oc of ["o'clock", "o’clock", "oclock"]) assert.equal(local(p("Call at 5 " + oc + " tomorrow").start), "17:00", oc);
  assert.equal(local(p("Call at 9 o'clock tomorrow").start), "09:00", "an hour with no part of the day reads as before");
  // Number words are hours beside am, pm, o'clock or a part of the day.
  assert.equal(local(p("dinner at eight tonight").start), "20:00");
  assert.equal(local(p("yoga six in the morning tomorrow").start), "06:00");
  assert.equal(local(p("Call at ten o'clock tomorrow").start), "10:00");
  assert.equal(p("Lunch with one friend Friday 1pm").title, "Lunch with one friend", "elsewhere they stay words");
  // half past, quarter past, quarter to.
  assert.equal(local(p("Board meeting at a quarter past ten tomorrow").start), "10:15");
  assert.equal(local(p("Call at quarter to twelve tomorrow").start), "11:45");
  assert.equal(local(p("Call at quarter to 1 tomorrow").start), "12:45");
  assert.equal(local(p("Train at half past 7 pm").start), "19:30");
  assert.equal(p("Quarter review Friday 3pm").title, "Quarter review", "quarter alone is a word");
  // A part of the day sets am or pm beside a clock time; after an ordinary word it stays in the title.
  assert.equal(p("Team night out Friday 7pm").title, "Team night out");
  assert.equal(p("early morning run 6am").title, "early morning run");
  assert.equal(p("Dinner Friday night").title, "Dinner", "with no clock time it's still the time of day");
  assert.equal(local(p("Dinner Friday night").start), "20:00");
  assert.equal(p("Standup Monday morning 9:30").title, "Standup");
});

test("parse: pasted invitations", () => {
  const now = new Date("2026-11-11T04:30:00Z"), timeZone = "Asia/Kolkata";
  const at = (d, h, mi = 0) => R.zonedTime(2026, 11, d, h, mi, timeZone).toISOString();
  const cases = [
    ["You're invited: Product launch\nWhen: Friday, November 13, 2026 5:00 PM – 6:00 PM (IST)\nWhere: https://zoom.us/j/123456?pwd=abc",
      "Product launch", at(13, 17), 60, "https://zoom.us/j/123456?pwd=abc"],
    ["Demo day\nFriday 13 Nov 2026 ⋅ 5:00 – 6:00pm\nIndia Standard Time - Kolkata\nJoining info: meet.google.com/abc-defg-hij",
      "Demo day", at(13, 17), 60, "https://meet.google.com/abc-defg-hij"],
    ["Invitation: Demo day @ Fri 13 Nov 2026 5pm - 6pm (IST) (sam@example.com)", "Demo day", at(13, 17), 60, ""],
    ["Town hall\nDate: 2026-11-20\nTime: 15:00 (GMT+00:00)\nLocation: Main hall", "Town hall", "2026-11-20T15:00:00.000Z", null, "Main hall"],
    ["Weekly sync\nJoin Zoom Meeting\nhttps://us02web.zoom.us/j/8812345678\nMeeting ID: 881 234 5678\nPasscode: 4242\nThursday 2pm", "Weekly sync", at(12, 14), null, "https://us02web.zoom.us/j/8812345678"]
  ];
  for (const [text, title, start, dur, place] of cases) {
    const r = R.parse(text, { now, timeZone });
    assert.deepEqual([r.title, r.start && r.start.toISOString(), r.dur, r.place], [title, start, dur, place], text.split("\n")[0]);
  }
  // A parsed line makes the same link the library makes from the same parts.
  const p = R.parse("Demo day Fri 5pm zoom.us/j/123", { now, timeZone });
  assert.equal(R.decode(R.createLink({ title: p.title, start: p.start, location: p.place, timeZone })).location, "https://zoom.us/j/123");
});

test("ring: the moment ring follows section 8", async () => {
  const ring = await import("../public/ring.js");
  // Noon at the top, midnight at the bottom, clockwise.
  assert.deepEqual([ring.angle(12), ring.angle(18), ring.angle(0), ring.angle(11, 30), ring.angle(22)], [0, 90, -180, -7.5, 150]);
  assert.deepEqual([ring.point(0, 44), ring.point(90, 44), ring.point(180, 44)], [[60, 16], [104, 60], [60, 104]]);
  // Night arc: radius 33, from 22:00 (150 degrees) clockwise to 06:00 (270 degrees), exactly as in mock-up 04.
  assert.equal(ring.arc(150, 270, 33), "M76.5 88.58A33 33 0 0 1 27 60");
  // Mock-up 04's dial at 11:30: the dot on radius 44, the hand to radius 30, the gap 18 degrees each side.
  const svg = ring.ringSVG({ h: 11, m: 30 });
  assert.match(svg, /class="r-dot" cx="54.26" cy="16.38" r="8"/);
  assert.match(svg, /class="r-hand" d="M60 60L56.08 30.26" stroke-width="5"/);
  assert.match(svg, /class="r-ring" cx="60" cy="60" r="44" pathLength="360" stroke-width="5" stroke-linecap="round" transform="rotate\(-79.5 60 60\)"/);
  const near = (p, q) => Math.abs(p[0] - q[0]) < 0.02 && Math.abs(p[1] - q[1]) < 0.02;
  assert.ok(near(ring.point(-7.5 + 18, 44), [68.02, 16.73]) && near(ring.point(-7.5 - 18, 44), [41.06, 20.29]), "gap ends match the mock-up");
  assert.match(svg, /class="r-night" d="M76.5 88.58A33 33 0 0 1 27 60" stroke-width="8"/);
  assert.match(svg, /class="r-pivot" cx="60" cy="60" r="4"/);
  assert.match(svg, /class="r-disc" cx="60" cy="60" r="46"/);
  assert.match(svg, /class="r-check" d="M42 62l12 12 24-27" stroke-width="6"/);
  assert.match(svg, /class="r-halo" cx="54.26" cy="16.38" r="15"/);
  assert.match(svg, /role="img" aria-label="Day dial showing 11:30 in the morning, reminder not set yet"/);
  // Every state draws and says what it is, with the time in words.
  for (const st of ring.STATES) assert.match(ring.ringSVG({ h: 17, state: st }), new RegExp('class="ring ring-' + st + '"'));
  assert.match(ring.ringSVG({ h: 1, state: "nope" }), /class="ring ring-open"/);
  assert.deepEqual([["held", 17, 0], ["soon", 9, 5], ["now", 0, 0], ["kept", 12, 30], ["missed", 21, 15]].map(([st, h, m]) => ring.ringLabel(h, m, st)), [
    "Day dial showing 5:00 in the afternoon, reminder set", "Day dial showing 9:05 in the morning, starting soon",
    "Day dial showing 12:00 at night, happening now", "Day dial showing 12:30 in the afternoon, done", "Day dial showing 9:15 at night, missed"]);
  assert.match(ring.ringSVG({ h: 1, label: 'a "b" <c>' }), /aria-label="a &quot;b&quot; &lt;c>"/);
  // The states themselves live in app.css: a 36-degree gap that closes in 320 ms, the disc for Now, muted for Missed.
  const css = readFileSync(join(root, "public/app.css"), "utf8");
  for (const rule of [".ring .r-night{stroke:var(--night-arc)}", ".ring .r-ring{stroke:var(--ink);stroke-dasharray:324 36;transition:stroke-dasharray .32s var(--spring)",
    ".ring-held .r-ring,.ring-soon .r-ring,.ring-kept .r-ring{stroke-dasharray:360 0}", ".ring .r-out{fill:var(--card)", ".ring-soon .r-halo{display:block;fill:var(--moment);opacity:.28",
    ".ring-now .r-disc{display:block;fill:var(--moment)}", ".ring-now .r-pivot,.ring-now .r-dot{fill:var(--on-moment)}", ".ring-kept .r-hand,.ring-kept .r-pivot{display:none}",
    ".ring-missed .r-ring,.ring-missed .r-hand{stroke:var(--muted)}", ".ring-missed .r-dot{fill:var(--card);stroke:var(--muted)"]) assert.ok(css.includes(rule), "app.css: " + rule);
});

test("validation", () => {
  assert.throws(() => R.encode({ start: "2026-12-01 10:00" }), /title is required/);
  assert.throws(() => R.encode({ title: "x", start: "2026-12-01 10:00", durationMinutes: 0 }), /durationMinutes/);
});

test("ics: valid structure, folded lines, alerts, credit", () => {
  const ics = R.toICS(sample);
  assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\n"));
  assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
  assert.ok(!/[^\r]\n/.test(ics), "only CRLF line breaks");
  for (const line of ics.split("\r\n")) assert.ok(Buffer.byteLength(line) <= 75, "line too long: " + line);
  assert.match(ics, /DTSTART:20261205T123000Z/);
  assert.match(ics, /DTEND:20261205T140000Z/);
  assert.match(ics, /TRIGGER:-PT60M/);
  assert.match(ics, /TRIGGER:PT0M/);
  assert.match(ics.replace(/\r\n /g, ""), /Made with remmynd\.space/);
});

test("calendar URLs carry the credit line", () => {
  assert.match(decodeURIComponent(R.googleCalendarUrl(sample)), /Made with remmynd\.space/);
  assert.match(R.outlookUrl(sample, { office: true }), /^https:\/\/outlook\.office\.com\//);
});

test("website and library produce the same links", () => {
  const app = readFileSync(join(root, "public/app.js"), "utf8");
  const pick = name => app.split("\n").find(l => l.startsWith("const " + name + "="));
  const siteEnc = new Function(pick("enc") + "; return enc;")();
  const siteDec = new Function(pick("dec") + "; return dec;")();
  const frag = R.encode(sample);
  const fromSite = siteDec(frag);
  assert.equal(fromSite.t, sample.title);
  assert.equal(parseInt(fromSite.s, 36) * 60000, Date.parse("2026-12-05T12:30:00Z"));
  const siteFrag = siteEnc({ t: "Café launch", s: Math.round(Date.parse("2026-12-24T10:00:00Z") / 60000).toString(36), l: "Mumbai" });
  const lib = R.decode(siteFrag);
  assert.equal(lib.title, "Café launch");
  assert.equal(lib.location, "Mumbai");
  assert.equal(lib.start.toISOString(), "2026-12-24T10:00:00.000Z");

  // Shared and private links, with the host's zone last, match the library byte for byte.
  const siteLink = new Function("BASE", pick("enc") + ";" + pick("linkFor") + "; return linkFor;")("https://remmynd.space/");
  const start = new Date("2026-12-24T10:00:00Z");
  const r = { t: "Café launch", s: Math.round(start.getTime() / 60000).toString(36), l: "Mumbai", z: "Asia/Kolkata" };
  const ev = { title: "Café launch", start, location: "Mumbai", timeZone: "Asia/Kolkata" };
  assert.equal(siteLink(r, null, false), R.createLink(ev));
  assert.equal(siteLink(r, null, true), R.createLink(ev, { private: true }));
  assert.match(app, /R\.createLink\(ev,\{base:BASE,private:F\.priv\.checked\}\)/, "the maker makes links with the library itself");
  assert.match(app, /^import \* as R from "\/remmynd\.js";$/m, "app.js imports the library");
});

test("website script parses", () => {
  const html = readFileSync(join(root, "public/index.html"), "utf8");
  const scripts = [...html.matchAll(/<script\s*>([\s\S]*?)<\/script\b[^>]*>/gi)].map(m => m[1]);
  assert.equal(scripts.length, 1, "only the theme line stays inline; the app is app.js");
  for (const js of scripts) assert.doesNotThrow(() => new Function(js), "inline script has a syntax error");
  assert.match(html, /<script src="\/db\.js" defer><\/script>\n<script type="module" src="\/app\.js"><\/script>\n<script src="\/push\.js" defer><\/script>/, "db.js, then app.js, then push.js");
  const app = readFileSync(join(root, "public/app.js"), "utf8").replace(/^import .*$/gm, "");
  assert.doesNotThrow(() => new Function(app), "public/app.js has a syntax error");
  for (const f of ["sw.js", "db.js"]) assert.doesNotThrow(() => new Function(readFileSync(join(root, "public", f), "utf8")), "public/" + f + " has a syntax error");
});

test("styles: app.css carries the 2.0 tokens and self-hosted fonts", () => {
  const css = readFileSync(join(root, "public/app.css"), "utf8");
  const tokens = readFileSync(join(root, "docs/v2/tokens.css"), "utf8");
  const tokenBlock = tokens.slice(0, tokens.indexOf("/* How the mock-up values")).trim();
  assert.ok(css.includes(tokenBlock), "public/app.css holds docs/v2/tokens.css unchanged");
  const components = css.slice(css.indexOf("/* ---------- theme switch support"));
  assert.ok(components.length > 1000, "component styles follow the tokens");
  assert.doesNotMatch(components, /#[0-9a-f]{3,8}\b|rgba?\(/i, "components use token names, not raw colours");

  const faces = [...css.matchAll(/@font-face\s*{([^}]*)}/g)].map(m => m[1]);
  assert.deepEqual(faces.map(f => /font-family:\s*"([^"]+)"/.exec(f)[1]), ["Geist", "Geist Mono"]);
  for (const f of faces) {
    assert.match(f, /font-display:\s*swap/);
    const file = /url\("([^"]+)"\)/.exec(f)[1];
    assert.ok(statSync(join(root, "public", file)).size > 10000, file + " is in public/");
  }
  assert.match(readFileSync(join(root, "public/fonts/OFL.txt"), "utf8"), /SIL OPEN FONT LICENSE Version 1\.1/);

  const html = readFileSync(join(root, "public/index.html"), "utf8");
  assert.ok(!/<style[\s>]/.test(html), "no inline style block left in index.html");
  assert.ok(!/\sstyle="/.test(html), "no inline style attributes left in index.html");
  assert.match(html, /<link rel="stylesheet" href="\/app\.css">/);
  for (const f of readdirSync(join(root, "public")).filter(f => /\.(html|css|js|webmanifest)$/.test(f))) {
    assert.doesNotMatch(readFileSync(join(root, "public", f), "utf8"), /fonts\.(googleapis|gstatic)\.com/, f + " loads Google Fonts");
  }
  const sw = readFileSync(join(root, "public/sw.js"), "utf8");
  for (const f of ["./app.css", "./fonts/geist-5.3-latin.woff2", "./fonts/geist-mono-5.3-latin.woff2"]) assert.ok(sw.includes('"' + f + '"'), "sw.js caches " + f);
});

test("theme switch: Auto, Light and Dark, kept in rm:theme, with matching theme-color", () => {
  const html = readFileSync(join(root, "public/index.html"), "utf8");
  const tokens = readFileSync(join(root, "docs/v2/tokens.css"), "utf8");
  const light = /:root\s*{[^}]*--paper:\s*(#[0-9A-Fa-f]{6})/.exec(tokens)[1];
  const dark = /:root\[data-theme="dark"\]\s*{[^}]*--paper:\s*(#[0-9A-Fa-f]{6})/.exec(tokens)[1];
  assert.match(html, new RegExp('id="tc-light" content="' + light + '" media="\\(prefers-color-scheme: light\\)"'));
  assert.match(html, new RegExp('id="tc-dark" content="' + dark + '" media="\\(prefers-color-scheme: dark\\)"'));
  // One switch in the footer and one in the menu, each Auto, Light, Dark.
  assert.deepEqual([...html.matchAll(/data-theme-set="(\w+)"[^>]*>(\w+)</g)].map(m => m[1] + ":" + m[2]), ["auto:Auto", "light:Light", "dark:Dark", "auto:Auto", "light:Light", "dark:Dark"]);
  assert.match(html, /<head>[\s\S]*localStorage\.getItem\("rm:theme"\)[\s\S]*<link rel="stylesheet" href="\/app\.css">/, "saved theme is applied before styles load");

  // Run the page's theme code against a tiny fake document.
  const appJs = readFileSync(join(root, "public/app.js"), "utf8");
  const src = appJs.slice(appJs.indexOf("const PAPER="), appJs.indexOf("/* ---------- install (PWA)"));
  const metas = { "#tc-light": { content: "" }, "#tc-dark": { content: "" } };
  const buttons = ["auto", "light", "dark"].map(t => { const b = { dataset: { themeSet: t }, attrs: {}, on: {} }; b.setAttribute = (k, v) => { b.attrs[k] = v; }; b.addEventListener = (e, f) => { b.on[e] = f; }; return b; });
  const docEl = { dataset: {} };
  const store = new Map();
  const localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
  const document = { documentElement: docEl, querySelectorAll: () => buttons };
  new Function("$", "document", "localStorage", src)(s => metas[s], document, localStorage);
  const pressed = () => buttons.filter(b => b.attrs["aria-pressed"] === "true").map(b => b.dataset.themeSet);

  assert.deepEqual(pressed(), ["auto"]);
  assert.equal(docEl.dataset.theme, undefined);
  assert.deepEqual([metas["#tc-light"].content, metas["#tc-dark"].content], [light, dark]);
  buttons[2].on.click();
  assert.equal(docEl.dataset.theme, "dark");
  assert.equal(store.get("rm:theme"), "dark");
  assert.deepEqual([metas["#tc-light"].content, metas["#tc-dark"].content], [dark, dark]);
  assert.deepEqual(pressed(), ["dark"]);
  buttons[1].on.click();
  assert.deepEqual([docEl.dataset.theme, store.get("rm:theme"), metas["#tc-dark"].content], ["light", "light", light]);
  buttons[0].on.click();
  assert.equal(docEl.dataset.theme, undefined);
  assert.equal(store.has("rm:theme"), false, "Auto clears the saved choice");
});

test("worker: /ics file, www redirect, named pages, static passthrough", async () => {
  const worker = (await import("../worker/index.js")).default;
  const env = { ASSETS: { fetch: () => new Response("static", { status: 200 }) } };
  const s = Math.round(Date.parse("2026-12-05T12:30:00Z") / 60000).toString(36);
  const d = Buffer.from(JSON.stringify({ t: "Demo day", s, l: "https://lu.ma/demo", u: "https://remmynd.space/#x" })).toString("base64url");

  const ics = await worker.fetch(new Request("https://remmynd.space/ics?d=" + d), env);
  assert.equal(ics.status, 200);
  assert.match(ics.headers.get("content-type"), /text\/calendar/);
  const body = await ics.text();
  assert.match(body, /SUMMARY:Demo day/);
  assert.match(body, /DTSTART:20261205T123000Z/);
  assert.match(body.replace(/\r\n /g, ""), /Made with remmynd\.space/);

  assert.equal((await worker.fetch(new Request("https://remmynd.space/ics?d=broken"), env)).status, 400);
  assert.equal((await worker.fetch(new Request("https://remmynd.space/ics", { method: "POST" }), env)).status, 405);

  const www = await worker.fetch(new Request("https://www.remmynd.space/abc?x=1"), env);
  assert.equal(www.status, 301);
  assert.equal(www.headers.get("location"), "https://remmynd.space/abc?x=1");

  const ex = await worker.fetch(new Request("https://remmynd.space/example"), env);
  assert.equal(ex.status, 302);
  assert.equal(ex.headers.get("location"), "https://remmynd.space/#example");

  assert.equal(await (await worker.fetch(new Request("https://remmynd.space/badge.svg"), env)).text(), "static");
});

// Just enough of Cloudflare's HTMLRewriter for the Worker's routes: remove elements matched by
// tag or tag[attr="value"], append HTML at the end of <head>, and replace what is inside #id.
class TestRewriter {
  constructor() { this.rules = []; }
  on(selector, handler) { this.rules.push([selector, handler]); return this; }
  transform(res) {
    const rules = this.rules;
    const body = new ReadableStream({ async start(c) {
      let html = await res.text();
      for (const [selector, h] of rules) {
        if (selector.startsWith("#")) {
          const open = new RegExp("<([a-z]+)\\b[^>]*\\bid=\"" + selector.slice(1) + "\"[^>]*>").exec(html);
          assert.ok(open, "the page has " + selector);
          const from = open.index + open[0].length, to = html.indexOf("</" + open[1] + ">", from);
          let inner = null;
          h.element({ setInnerContent: (c, o) => { assert.ok(o && o.html, "set as HTML"); inner = c; } });
          if (inner !== null) html = html.slice(0, from) + inner + html.slice(to);
          continue;
        }
        const [, tag, attr, val] = /^([a-z]+)(?:\[([a-z:-]+)="([^"]*)"\])?$/.exec(selector);
        if (tag === "head") {
          let extra = "";
          h.element({ append: (s, o) => { assert.ok(o && o.html, "preview tags are appended as HTML"); extra += s; } });
          html = html.replace("</head>", extra + "</head>");
          continue;
        }
        const re = tag === "title" ? /<title\b[^>]*>[\s\S]*?<\/title>/g : new RegExp("<" + tag + "\\b[^>]*>", "g");
        html = html.replace(re, el => {
          if (attr && !el.includes(attr + '="' + val + '"')) return el;
          let gone = false;
          h.element({ remove: () => { gone = true; } });
          return gone ? "" : el;
        });
      }
      c.enqueue(new TextEncoder().encode(html));
      c.close();
    } });
    return new Response(body, res);
  }
}

function shellEnv() {
  const shell = readFileSync(join(root, "public/index.html"), "utf8");
  return { ASSETS: { fetch: req => new URL(req.url).pathname === "/"
    ? new Response(shell, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=600", etag: '"shell"' } })
    : new Response("static") } };
}

test("worker: /r/ links get escaped preview tags and are never cached", async () => {
  const worker = (await import("../worker/index.js")).default;
  const env = shellEnv();
  const saved = globalThis.HTMLRewriter;
  globalThis.HTMLRewriter = TestRewriter;
  try {
    const get = async path => { const res = await worker.fetch(new Request("https://remmynd.space" + path), env); return { res, html: await res.text() }; };
    const count = (html, re) => (html.match(re) || []).length;
    const path = R.toPath({ title: "Demo day", start: "2026-11-13 17:00", timeZone: "Asia/Kolkata" });
    const { res, html } = await get(path);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-robots-tag"), "noindex");
    assert.equal(res.headers.get("etag"), null);
    assert.ok(html.includes("<title>Demo day · remmynd</title>"));
    assert.ok(html.includes('<meta property="og:title" content="Demo day">'));
    assert.ok(html.includes('<meta property="og:description" content="Fri 13 Nov, 5:00 PM IST · Tap to get reminded">'));
    assert.ok(html.includes('<meta name="twitter:title" content="Demo day">'));
    assert.ok(html.includes('<meta name="twitter:description" content="Fri 13 Nov, 5:00 PM IST · Tap to get reminded">'));
    assert.ok(html.includes('<meta property="og:url" content="https://remmynd.space' + path + '">'));
    assert.match(html, new RegExp('<meta property="og:image" content="https://remmynd.space/og' + path + '\\.png\\?v=[0-9a-z]+">'), "the image is this reminder's live picture");
    assert.equal(count(html, /property="og:image"/g), 1, "the shell's static picture is replaced, not doubled");
    assert.equal(count(html, /name="twitter:image"/g), 1);
    assert.equal(count(html, /property="og:title"/g), 1);
    assert.equal(count(html, /<title>/g), 1);
    assert.equal(count(html, /rel="canonical"/g), 0);

    // A hostile title stays text.
    const evil = '"><script>alert(1)</script><meta x="';
    const e = await get(R.toPath({ title: evil, start: "2026-11-13 17:00", timeZone: "Asia/Kolkata" }));
    assert.ok(!e.html.includes("<script>alert(1)"), "no script injected");
    assert.ok(e.html.includes('<meta property="og:title" content="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;meta x=&quot;">'));
    assert.ok(e.html.includes("<title>&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;meta x=&quot; · remmynd</title>"));

    // No zone in the link: the time is printed in UTC.
    const u = await get(R.toPath({ title: "Launch", start: "2026-11-13T11:30Z" }));
    assert.ok(u.html.includes('<meta property="og:description" content="Fri 13 Nov, 11:30 AM UTC · Tap to get reminded">'));

    // Bad payloads get the plain shell, still never cached.
    const noTitle = Buffer.from(JSON.stringify({ t: "", s: "htqsu" })).toString("base64url");
    for (const bad of ["/r/", "/r/zzz", "/r/" + "a".repeat(2001), "/r/abc%3Cdef", "/r/" + noTitle]) {
      const b = await get(bad);
      assert.equal(b.res.status, 200, bad);
      assert.equal(b.res.headers.get("cache-control"), "no-store", bad);
      assert.ok(b.html.includes('<meta property="og:title" content="remmynd">'), bad + " gets the plain shell");
    }
    assert.equal((await worker.fetch(new Request("https://remmynd.space" + path, { method: "POST" }), env)).status, 405);
  } finally { globalThis.HTMLRewriter = saved; }
});

test("worker: /new redirects exact times to the /r/ link", async () => {
  const worker = (await import("../worker/index.js")).default;
  const env = shellEnv();
  const go = q => worker.fetch(new Request("https://remmynd.space/new?" + q), env);

  let res = await go("t=Demo+day&at=2026-12-05T18:00&tz=Asia/Kolkata&d=90&l=https://lu.ma/demo");
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const to = res.headers.get("location");
  assert.match(to, /^https:\/\/remmynd\.space\/r\/[A-Za-z0-9_-]+$/);
  const r = R.decode(to);
  assert.deepEqual([r.title, r.start.toISOString(), r.durationMinutes, r.location, r.timeZone], ["Demo day", "2026-12-05T12:30:00.000Z", 90, "https://lu.ma/demo", "Asia/Kolkata"]);
  assert.equal(to, R.createLink(R.fromQuery("t=Demo+day&at=2026-12-05T18:00&tz=Asia/Kolkata&d=90&l=https://lu.ma/demo")), "the Worker and the library make the same link");

  res = await go("t=Demo&at=2026-12-05T18:00Z");
  assert.equal(res.status, 302);
  assert.equal(R.decode(res.headers.get("location")).start.toISOString(), "2026-12-05T18:00:00.000Z");
  res = await go("t=Demo&at=2026-12-05T18:00%2B05:30");
  assert.equal(R.decode(res.headers.get("location")).start.toISOString(), "2026-12-05T12:30:00.000Z");

  // No zone, or something missing: the shell, which reads the time in the visitor's zone or opens the maker.
  for (const q of ["t=Demo&at=2026-12-05T18:00", "at=2026-12-05T18:00&tz=UTC", "t=Demo&at=soon&tz=UTC", "t=Demo&at=2026-12-05T18:00&tz=Mars/Base"]) {
    res = await go(q);
    assert.equal(res.status, 200, q);
    assert.equal(res.headers.get("cache-control"), "no-store", q);
    assert.match(await res.text(), /<title>remmynd<\/title>/, q);
  }
  assert.equal((await worker.fetch(new Request("https://remmynd.space/new?t=x", { method: "POST" }), env)).status, 405);
});

test("connector: an MCP server that makes and reads reminder links, and stores nothing", async () => {
  const worker = (await import("../worker/index.js")).default;
  const { TOOLS, SUPPORTED } = await import("../worker/mcp.js");
  const env = shellEnv();
  const V = "2026-07-28";
  const meta = { "io.modelcontextprotocol/protocolVersion": V, "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
  const post = (body, headers = {}) => worker.fetch(new Request("https://remmynd.space/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), env);
  // A modern request: version in _meta and in the headers, which must match the body.
  const call = (method, params = {}, headers) => post({ jsonrpc: "2.0", id: 7, method, params: { ...params, _meta: meta } },
    { "mcp-protocol-version": V, "mcp-method": method, ...(method === "tools/call" ? { "mcp-name": params.name } : {}), ...headers });
  const json = async res => ({ status: res.status, body: await res.json() });
  const tool = async (name, args) => (await json(await call("tools/call", { name, arguments: args }))).body.result;

  // Discovery and the tool list.
  let r = await json(await call("server/discover"));
  assert.equal(r.status, 200);
  assert.equal(r.body.result.resultType, "complete");
  assert.deepEqual(r.body.result.supportedVersions, SUPPORTED);
  assert.ok(SUPPORTED.includes("2026-07-28") && SUPPORTED.includes("2025-06-18"));
  assert.deepEqual(r.body.result.capabilities, { tools: {} });
  assert.equal(r.body.result._meta["io.modelcontextprotocol/serverInfo"].name, "remmynd");
  assert.match(r.body.result.instructions, /IANA time zone/);
  r = await json(await call("tools/list"));
  assert.deepEqual(r.body.result.tools.map(t => t.name), ["make_reminder_link", "make_reminder_from_text", "read_reminder_link"], "always the same order");
  for (const t of r.body.result.tools) {
    assert.equal(t.inputSchema.additionalProperties, false, t.name);
    assert.equal(t.annotations.readOnlyHint, true, t.name);
    assert.equal(t.annotations.openWorldHint, false, t.name);
    assert.ok(t.outputSchema && t.description && t.title, t.name);
  }
  assert.deepEqual(r.body.result.tools, TOOLS);

  // make_reminder_link: the same link the library and the website make.
  let out = await tool("make_reminder_link", { title: "Demo day", start: "2026-12-04T17:00", time_zone: "Asia/Kolkata", duration_minutes: 90, location: "https://lu.ma/demo", host: "Northwind" });
  assert.equal(out.isError, false);
  assert.equal(out.resultType, "complete");
  const expected = R.createLink({ title: "Demo day", start: "2026-12-04T17:00", timeZone: "Asia/Kolkata", durationMinutes: 90, location: "https://lu.ma/demo", host: "Northwind" });
  assert.equal(out.structuredContent.link, expected);
  assert.deepEqual([out.structuredContent.starts_at, out.structuredContent.time_zone, out.structuredContent.duration_minutes, out.structuredContent.private], ["2026-12-04T11:30:00.000Z", "Asia/Kolkata", 90, false]);
  assert.equal(out.content[0].text, "Demo day · Fri 4 Dec, 5:00 PM IST · 1 h 30 min · https://lu.ma/demo\n" + expected);
  assert.deepEqual(JSON.parse(out.content[1].text), out.structuredContent, "the structured result also comes as JSON text");
  out = await tool("make_reminder_link", { title: "Demo day", start: "2026-12-04T11:30Z", private: true });
  assert.match(out.structuredContent.link, /^https:\/\/remmynd\.space\/#[A-Za-z0-9_-]+$/, "a private link keeps everything after #");
  assert.match(out.content[0].text, /Private link/);

  // Mistakes come back as tool errors the assistant can fix, not protocol errors.
  for (const [args, said] of [
    [{ title: "Demo", start: "2026-12-04T17:00" }, /Which time zone/],
    [{ title: "Demo", start: "2026-12-04T17:00", time_zone: "Mars/Base" }, /isn't a time zone/],
    [{ title: " ", start: "2026-12-04T17:00Z" }, /title/],
    [{ title: "Demo", start: "soon", time_zone: "UTC" }, /Could not read the time/],
    [{ title: "Demo", start: "2026-12-04T17:00Z", duration_minutes: 0 }, /1 to 1440/]
  ]) {
    out = await tool("make_reminder_link", args);
    assert.equal(out.isError, true, JSON.stringify(args));
    assert.match(out.content[0].text, said);
  }

  // make_reminder_from_text reads a line like the bar does, in the person's zone.
  out = await tool("make_reminder_from_text", { text: "Dentist Tue 4pm at Smile Clinic", time_zone: "Europe/London", now: "2026-11-11T10:00:00Z" });
  assert.equal(out.isError, false);
  assert.deepEqual([out.structuredContent.title, out.structuredContent.starts_at, out.structuredContent.location, out.structuredContent.time_zone], ["Dentist", "2026-11-17T16:00:00.000Z", "Smile Clinic", "Europe/London"]);
  out = await tool("make_reminder_from_text", { text: "Standup tomorrow 9:30 for 15 min https://meet.example/abc", time_zone: "Asia/Kolkata", now: "2026-11-11T10:00:00Z" });
  assert.deepEqual([out.structuredContent.starts_at, out.structuredContent.duration_minutes, out.structuredContent.location], ["2026-11-12T04:00:00.000Z", 15, "https://meet.example/abc"]);
  out = await tool("make_reminder_from_text", { text: "Dentist sometime", time_zone: "Europe/London" });
  assert.equal(out.isError, true);
  assert.match(out.content[0].text, /No day or time/);
  out = await tool("make_reminder_from_text", { text: "Dentist Tue 4pm", time_zone: "nowhere" });
  assert.equal(out.isError, true);

  // read_reminder_link reads both kinds of link, and says plainly when it isn't one.
  out = await tool("read_reminder_link", { link: expected });
  assert.deepEqual([out.structuredContent.title, out.structuredContent.duration_minutes, out.structuredContent.host, out.structuredContent.link], ["Demo day", 90, "Northwind", expected]);
  out = await tool("read_reminder_link", { link: "https://example.com/hello" });
  assert.equal(out.isError, true);

  // Protocol errors: unknown tool and method, unsupported version, headers that don't match the body.
  r = await json(await call("tools/call", { name: "delete_everything", arguments: {} }));
  assert.equal(r.body.error.code, -32602);
  r = await json(await call("prompts/list"));
  assert.deepEqual([r.status, r.body.error.code], [404, -32601]);
  r = await json(await post({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { ...meta, "io.modelcontextprotocol/protocolVersion": "1900-01-01" } } }, { "mcp-protocol-version": "1900-01-01", "mcp-method": "tools/list" }));
  assert.deepEqual([r.status, r.body.error.code, r.body.error.data.supported], [400, -32022, SUPPORTED]);
  for (const h of [{ "mcp-method": "tools/list" }, { "mcp-protocol-version": "2025-11-25" }, { "mcp-name": "read_reminder_link" }]) {
    r = await json(await call("tools/call", { name: "make_reminder_link", arguments: {} }, h));
    assert.deepEqual([r.status, r.body.error.code], [400, -32020], JSON.stringify(h));
  }
  r = await json(await call("tools/list", {}, { "mcp-method": "tools/call" }));
  assert.deepEqual([r.status, r.body.error.code], [400, -32020]);
  const b64 = "=?base64?" + Buffer.from("read_reminder_link").toString("base64") + "?=";
  r = await json(await call("tools/call", { name: "read_reminder_link", arguments: { link: expected } }, { "mcp-name": b64 }));
  assert.equal(r.body.result.isError, false, "an encoded Mcp-Name is decoded before it's compared");

  // Legacy clients: initialize, then plain requests, with no session id minted.
  let res = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old", version: "1" } } });
  r = await json(res);
  assert.deepEqual([r.body.result.protocolVersion, r.body.result.capabilities, r.body.result.serverInfo.name], ["2025-06-18", { tools: { listChanged: false } }, "remmynd"]);
  assert.equal(res.headers.get("mcp-session-id"), null);
  r = await json(await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-01-01" } }));
  assert.equal(r.body.result.protocolVersion, "2025-11-25", "an unknown version gets the newest handshake version");
  assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" }, { "mcp-protocol-version": "2025-06-18" })).status, 202);
  r = await json(await post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { "mcp-protocol-version": "2025-06-18" }));
  assert.equal(r.body.result.tools.length, 3);
  assert.equal(r.body.result.resultType, undefined, "legacy results keep the legacy shape");
  r = await json(await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "make_reminder_link", arguments: { title: "Demo day", start: "2026-12-04T17:00", time_zone: "Asia/Kolkata", duration_minutes: 90, location: "https://lu.ma/demo", host: "Northwind" } } }));
  assert.equal(r.body.result.structuredContent.link, expected, "no header at all reads as 2025-03-26");
  assert.equal((await json(await post({ jsonrpc: "2.0", id: 4, method: "ping" }))).body.result.resultType, undefined);

  // Transport rules: GET has no stream, a browser gets the docs, bad origins, bodies and batches are refused.
  const get = headers => worker.fetch(new Request("https://remmynd.space/mcp", { headers }), env);
  assert.equal((await get({ accept: "text/event-stream" })).status, 405);
  res = await get({ accept: "text/html,application/xhtml+xml" });
  assert.deepEqual([res.status, res.headers.get("location")], [302, "https://remmynd.space/docs#connector"]);
  assert.equal((await worker.fetch(new Request("https://remmynd.space/mcp", { method: "DELETE" }), env)).status, 405);
  assert.equal((await worker.fetch(new Request("https://remmynd.space/mcp", { method: "OPTIONS" }), env)).status, 204);
  assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "null" })).status, 403);
  assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://app.example" })).status, 200);
  assert.equal((await post("{nope")).status, 400);
  assert.equal((await post([{ jsonrpc: "2.0", id: 1, method: "ping" }])).status, 400);
  assert.equal((await post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "x".repeat(40000) } }))).status, 413);
  assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { "content-type": "text/plain" })).status, 415);
  res = await call("tools/list");
  assert.deepEqual([res.headers.get("cache-control"), res.headers.get("content-type"), res.headers.get("set-cookie")], ["no-store", "application/json", null]);

  // Nothing is stored: the connector never gets the database or any other binding.
  const index = readFileSync(join(root, "worker/index.js"), "utf8"), mcp = readFileSync(join(root, "worker/mcp.js"), "utf8");
  assert.match(index, /return handleMcp\(request, url\);/);
  assert.doesNotMatch(mcp, /env\.|fetch\(|console\./);
});

test("embed: the reminder card any site can show, drawn from the link and never stored", async () => {
  const worker = (await import("../worker/index.js")).default;
  const { EMBED_CSP } = await import("../worker/embed.js");
  const env = shellEnv();
  const get = (path, init) => worker.fetch(new Request("https://remmynd.space" + path, init), env);
  const link = R.createLink({ title: "Demo <day> & \"night\"", start: "2026-12-05T18:00", timeZone: "Asia/Kolkata", durationMinutes: 90, host: "North<wind>" });
  const code = link.split("/r/")[1];

  let res = await get("/embed/" + code + "?theme=dark");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-robots-tag"), "noindex");
  assert.equal(res.headers.get("content-security-policy"), EMBED_CSP);
  assert.match(EMBED_CSP, /frame-ancestors \*/, "any site may frame the card");
  assert.match(EMBED_CSP, /script-src 'self'; style-src 'self'/, "and it runs only this site's own files");
  assert.equal(res.headers.get("x-frame-options"), null);
  const html = await res.text();
  assert.match(html, /<html lang="en" data-theme="dark">/);
  assert.ok(html.includes('<b class="em-title">Demo &lt;day&gt; &amp; &quot;night&quot;</b>'), "the title is escaped");
  assert.ok(html.includes('<span class="em-host"> · from North&lt;wind&gt;</span>'), "so is the host");
  assert.ok(html.includes('href="https://remmynd.space/r/' + code + '" target="_blank" rel="noopener"'), "Remind me opens the shared link in a new tab");
  assert.ok(html.includes("Sat 5 Dec, 6:00 PM IST"), "without script, the time in the host's zone");
  assert.match(html, /<svg class="ring ring-(open|soon|now|missed)"/);
  assert.match(html, /data-start="\d+" data-end="\d+"/);
  assert.ok(html.includes('<link rel="stylesheet" href="/embed.css">') && html.includes('<script type="module" src="/embed.js"></script>'));
  assert.doesNotMatch(html, /\son[a-z]+="|\sstyle="|<script>/, "nothing the card's policy would block");
  assert.doesNotMatch(await (await get("/embed/" + code)).text(), /data-theme/, "no theme asked for: it follows the system");

  res = await get("/embed/example");
  assert.equal(res.status, 200);
  const ex = await res.text();
  assert.ok(ex.includes(" data-example") && ex.includes('href="https://remmynd.space/example"'));
  for (const bad of ["/embed/", "/embed/zzz", "/embed/" + "a".repeat(2100), "/embed/abc.def"]) assert.equal((await get(bad)).status, 404, bad);
  assert.equal((await get("/embed/" + code, { method: "POST" })).status, 405);
  assert.equal((await get("/embed/" + code, { method: "HEAD" })).status, 200);

  // The page's script shows the time in the visitor's zone; its styles use the tokens.
  const js = readFileSync(join(root, "public/embed.js"), "utf8"), css = readFileSync(join(root, "public/embed.css"), "utf8");
  assert.match(js, /^import \{ ringSVG, ringLabel \} from "\/ring\.js";$/m);
  assert.match(js, /new Intl\.DateTimeFormat\(undefined, \{ hour: "numeric", minute: "2-digit" \}\)/);
  const parts = css.split("/* ---------- the card ---------- */");
  assert.equal(parts.length, 2);
  assert.doesNotMatch(parts[1].replace(/\/\*[\s\S]*?\*\//g, ""), /#[0-9a-f]{3,8}\b|rgba?\(/i, "embed.css: below the tokens, token names only");
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ""), /(^|[;{\s])color-scheme\s*:/, "no color-scheme, so the frame stays see-through on any page");
  assert.ok(!firstVisit({ cache: true }).some(f => /^embed\./.test(f)), "the app's first visit doesn't load the card's files");

  // The library and the command line write the snippet; private links are refused.
  assert.equal(R.embedURL(link), "https://remmynd.space/embed/" + code);
  assert.equal(R.embedURL(link + "/", { theme: "light" }), "https://remmynd.space/embed/" + code + "?theme=light");
  assert.equal(R.embedURL("http://localhost:8787/r/" + code), "http://localhost:8787/embed/" + code, "self-hosted links keep their host");
  assert.equal(R.embedHTML(link, { theme: "dark" }), '<iframe src="https://remmynd.space/embed/' + code + '?theme=dark" title="Reminder: Demo <day> &amp; &quot;night&quot;" width="440" height="112" style="width:100%;max-width:440px;border:0" loading="lazy"></iframe>');
  assert.throws(() => R.embedURL(R.createLink({ title: "x", start: "2026-12-05T18:00Z" }, { private: true })), /Private links can't be embedded/);
  assert.throws(() => R.embedHTML("https://example.com/hello"), /Not a remmynd shared link/);
  const cli = (...args) => execFileSync(process.execPath, [join(root, "bin/remmynd.js"), ...args], { encoding: "utf8" });
  assert.ok(cli("Demo day", "--at", "2026-12-05 18:00", "--tz", "Asia/Kolkata", "--embed").includes('<iframe src="https://remmynd.space/embed/'));
  assert.throws(() => execFileSync(process.execPath, [join(root, "bin/remmynd.js"), "Demo", "--at", "2026-12-05 18:00", "--tz", "UTC", "--embed", "--private"], { stdio: "pipe" }), /needs a shared link/);

  // For hosts shows a live example and the snippet; the docs explain it.
  const hosts = readFileSync(join(root, "public/hosts/index.html"), "utf8"), docs = readFileSync(join(root, "public/docs/index.html"), "utf8");
  assert.ok(hosts.includes('<iframe class="embed-demo" src="/embed/example" title="Example reminder card" width="440" height="112" loading="lazy"></iframe>'));
  for (const page of [hosts, docs]) assert.ok(page.includes("&lt;iframe src=&quot;https://remmynd.space/embed/your-link&quot;"), "the snippet is shown as text");
  assert.ok(docs.includes('<h2 id="embed">Reminder card</h2>'));

  // The countdown line (ADDENDUM-1, slice 6). The Worker writes the first value, so the card is right before its script runs.
  const { embedHTML, EMBED_CSP: csp } = await import("../worker/embed.js");
  const C = await import("../public/clock.js");
  const t0 = Date.parse("2026-11-11T14:10:00Z");
  const rem = secs => ({ title: "Demo day", start: new Date(t0 + secs * 1000), durationMinutes: 60, host: "", timeZone: "Asia/Kolkata" });
  for (const [secs, first] of [[12 * 86400, "in 12 days"], [28 * 3600 + 753.4, "1d 04:12:33"], [2537.2, "00:42:17"], [-600, "Live now"], [-7200, "Ended"]]) {
    assert.ok(embedHTML(rem(secs), { link, origin: "https://remmynd.space", now: t0 }).includes('<b class="em-left">' + first + "</b>"), first);
    assert.ok(embedHTML(rem(secs), { link, origin: "https://remmynd.space", now: t0, screen: true }).includes('<p class="em-left">' + first + "</p>"), "screen: " + first);
    assert.equal(C.countdown(t0 + secs * 1000, t0 + secs * 1000 + 36e5, t0), first);
  }
  // The one-second timer runs only inside 48 hours; before that every 30 seconds, waking for the 48-hour mark, the start and the end.
  const S = t0 + 3 * 86400e3, E = S + 36e5;
  assert.equal(C.nextTick(S, E, t0), 30000, "three days away: every 30 seconds");
  assert.equal(C.nextTick(S, E, S - 2 * 86400e3 - 10000), 10005, "wakes at the 48-hour mark");
  assert.equal(C.nextTick(S, E, S - 2 * 86400e3 + 400), 605, "inside 48 hours: at the next second");
  assert.equal(C.nextTick(S, E, S - 5000), 1005);
  assert.equal(C.nextTick(S, E, S + 1000), 30000, "live: every 30 seconds");
  assert.equal(C.nextTick(S, E, E - 2000), 2005, "and right at the end");
  assert.equal(C.nextTick(S, E, E + 1), 30000, "ended");
  for (let n = t0; n < E + 7200e3; n += 3 * 3600e3 + 1234) assert.equal(C.nextTick(S, E, n) <= 1005, S - n > 0 && S - n <= 2 * 86400e3, "one second only inside 48 hours, at " + (S - n) / 1000 + " s");
  assert.match(js, /^import \{ countdown, nextTick \} from "\/clock\.js";$/m);
  assert.ok(js.includes("setTimeout(paint, nextTick(start, end, Date.now()));") && !js.includes("setInterval"), "one timer, set from nextTick");
  assert.ok(readFileSync(join(root, "worker/badge.js"), "utf8").includes('import { clockText } from "../public/clock.js";'), "the badge and the card share one clock");
  assert.ok(!firstVisit({ cache: true }).includes("clock.js"), "not part of the app's first visit");

  // ?screen=1: the ring, the title, the countdown in large type and a QR code of the link. No button, and the same security policy.
  assert.equal(csp, "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors *", "the card's security policy is unchanged");
  res = await get("/embed/" + code + "?screen=1");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-security-policy"), csp);
  const screen = await res.text();
  const { qrSVG } = await import("../public/qr.js");
  assert.ok(screen.includes('<main class="em em-screen"') && screen.includes('<body class="screen">'));
  assert.ok(screen.includes(qrSVG(link, { label: 'QR code that opens the reminder for Demo <day> & "night"' })), "a QR code of the shared link");
  assert.ok(screen.includes("<figcaption>Scan to get reminded</figcaption>"));
  assert.ok(screen.includes('<h1 class="em-title">Demo &lt;day&gt; &amp; &quot;night&quot;</h1>') && screen.includes('width="160" height="160"'));
  assert.ok(screen.includes("Reminder · from North&lt;wind&gt;"));
  assert.doesNotMatch(screen, /<a |em-btn|Remind me/, "nothing to tap on a screen");
  assert.doesNotMatch(screen, /\son[a-z]+="|\sstyle="|<script>/, "nothing the card's policy would block");
  assert.ok((await (await get("/embed/example?screen=1")).text()).includes(qrSVG("https://remmynd.space/example", { label: "QR code that opens the reminder for Demo day" })));
  assert.doesNotMatch(await (await get("/embed/" + code + "?screen=0")).text(), /em-screen/);
  assert.ok(hosts.includes("<code>?screen=1</code>") && hosts.includes('href="/embed/example?screen=1"') && docs.includes("<code>?screen=1</code>"), "For hosts and the docs explain it");
});

test("live badge: a picture that counts down with styles alone, drawn from the link and never stored", async () => {
  const worker = (await import("../worker/index.js")).default;
  const B = await import("../worker/badge.js");
  const env = shellEnv();
  const get = (path, init) => worker.fetch(new Request("https://remmynd.space" + path, init), env);
  const now = Date.parse("2026-11-11T14:10:00Z");
  const at = (secs, extra = {}) => ({ title: "Demo day", start: new Date(now + secs * 1000), durationMinutes: 60, host: "", timeZone: "Asia/Kolkata", ...extra });
  const bytes = s => Buffer.byteLength(s);

  // The five states, what the clock shows in each, and how long a copy may be kept.
  for (const [secs, state, clock] of [
    [12 * 86400, "far", "in 12 days"], [28 * 3600 + 753.4, "near", "1d 04:12:33"], [4 * 3600 + 65, "near", "04:01:04"],
    [2537.2, "soon", "00:42:17"], [3600, "soon", "00:59:59"], [-600, "now", null], [-7200, "ended", null]
  ]) {
    assert.equal(B.badgeState(now + secs * 1000, now + secs * 1000 + 3600000, now), state, secs + " s");
    if (clock) assert.equal(B.clockText(secs), clock, secs + " s");
  }
  // A digit changes the instant its second is used up: 37.4 s left shows :37, 37.0 s shows :36.
  assert.equal(B.clockText(37.4), "00:00:37");
  assert.equal(B.clockText(37), "00:00:36");

  // Each column starts on its current digit, with a negative delay for the part of it already used up.
  const L = 28 * 3600 + 753.4;
  assert.deepEqual(["h", "mt", "mo", "st", "so"].map(k => B.column(k, L)), [
    { value: "04", index: 19, delay: -71246.6 }, { value: "1", index: 4, delay: -2846.6 }, { value: "2", index: 7, delay: -446.6 },
    { value: "3", index: 2, delay: -26.6 }, { value: "3", index: 6, delay: -6.6 }]);
  // At any moment, the columns read the same as the clock.
  for (let left = 0.25; left < 2 * 86400; left += 7777.7) {
    const c = k => B.column(k, left).value;
    assert.equal(c("h") + ":" + c("mt") + c("mo") + ":" + c("st") + c("so"), B.clockText(left).replace(/^1d /, ""), left + " s");
  }

  const near = B.liveBadgeSVG(at(L), { now });
  assert.ok(near.includes("#c0{animation:c24 86400s steps(24) -71246.6s infinite}") && near.includes("#c4{animation:c10 10s steps(10) -6.6s infinite}"));
  assert.ok(near.includes('<g id="c0" transform="translate(0 -494)">'), "where animations don't run, the first frame is still right");
  assert.ok(near.includes("@keyframes c10{from{transform:translateY(0)}to{transform:translateY(-260px)}}"));
  // Every unit moves: "1d" goes at the day mark, then Soon, Live now and Ended arrive on time, so a picture left open stays true.
  assert.ok(near.includes("#dd{animation:out 1ms 15153.4s forwards}") && near.includes("#hm{animation:sh 1ms 15153.4s forwards}"));
  assert.ok(near.includes("#s{opacity:0;animation:in 1ms 97953.4s forwards,out 1ms 101553.4s forwards}"), "the last hour: the tint and the glowing dot");
  assert.ok(near.includes("#n{opacity:0;animation:in 1ms 101553.4s forwards,out 1ms 105153.4s forwards}"), "Live now from the start to the end");
  assert.ok(near.includes("#e{opacity:0;animation:in 1ms 105153.4s forwards}"), "then Ended");
  assert.match(near, /@media \(prefers-reduced-motion:reduce\)\{#k,#t\{display:none\}#rd\{display:inline\}/, "a frozen countdown would be wrong: the date takes its place");
  assert.ok(near.includes(">Thu 12 Nov, 11:52 PM IST</text>") && near.includes(">THU 12 NOV · 11:52 PM IST</text>"));
  assert.ok(near.includes(">Remind me</text>") && near.includes(">remmynd</text>"), "the mark is always there");

  for (const [secs] of [[12 * 86400], [L], [2537.2], [-600], [-7200]]) for (const size of ["", "mini"]) for (const theme of ["", "light", "dark"]) {
    const svg = B.liveBadgeSVG(at(secs, { title: "Q&A <night> \"live\" with the whole team and everyone else we know".repeat(3) }), { now, size, theme });
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="'), "an SVG");
    assert.ok(bytes(svg) < 8000, "under 8 KB: " + bytes(svg));
    assert.doesNotMatch(svg, /<script|href|url\(|\son[a-z]+=/i, "no script, no links, nothing to fetch");
    assert.doesNotMatch(svg.replace('xmlns="http://www.w3.org/2000/svg"', ""), /:\/\//, "no address of another host");
    assert.ok(svg.includes("Q&amp;A &lt;night&gt; &quot;live&quot;"), "the title is escaped");
    assert.doesNotMatch(svg, /Q&A|<night>/);
    assert.equal(svg.includes("prefers-color-scheme"), !theme, "follows the system unless a theme is pinned");
    if (theme === "dark") assert.ok(svg.includes("--bg:#17191D") && !svg.includes("--bg:#FFFFFF"));
    assert.ok(svg.includes(size ? ' height="28"' : ' width="360" height="96"'));
  }
  const soon = B.liveBadgeSVG(at(2537.2), { now });
  assert.ok(soon.includes("#k{fill:var(--ot)}") && !soon.includes("#s{opacity:0"), "already in the last hour: tinted from the first frame");
  assert.ok(B.liveBadgeSVG(at(-600), { now }).includes(">Live now</text>") && B.liveBadgeSVG(at(-600), { now }).includes(">Open</text>"));
  const ended = B.liveBadgeSVG(at(-7200), { now });
  assert.ok(ended.includes(">Ended</text>") && ended.includes(">11 NOV 2026</text>") && ended.includes(">Make yours</text>"));
  assert.doesNotMatch(ended, /Remind me|Live now|@keyframes c10[\s\S]*#c0/, "an ended badge doesn't tick");
  assert.doesNotMatch(B.liveBadgeSVG(at(12 * 86400), { now }), /#c0|prefers-reduced-motion/, "a far badge shows days and doesn't tick");
  assert.equal(B.fit("A very long title that goes on and on", 15, 158).text, "A very long title that…");

  // The example is always a little over a day away, so it always ticks.
  for (const t of ["2026-11-11T16:59:59Z", "2026-11-11T17:00:00Z", "2026-11-11T17:00:01Z", "2026-11-12T03:00:00Z"]) {
    const n = Date.parse(t), r = B.exampleReminder(n), left = (r.start.getTime() - n) / 1000;
    assert.ok(left > 86400 && left <= 2 * 86400 && B.badgeState(r.start.getTime(), r.start.getTime() + 3600000, n) === "near", t);
  }

  // The route: headers per state, 404 and 405, and nothing kept.
  const link = R.createLink({ title: "Demo <day> & \"night\"", start: "2026-12-05T18:00", timeZone: "Asia/Kolkata" });
  const code = link.split("/r/")[1];
  const respond = async (secs, query = "") => B.badgeResponse(new Request("https://remmynd.space/b/" + R.encode(at(secs)) + ".svg" + query), env, new URL("https://remmynd.space/b/" + R.encode(at(secs)) + ".svg" + query), now);
  for (const [secs, cache] of [[12 * 86400, "public, max-age=600"], [L, "no-cache"], [2537.2, "no-cache"], [-600, "no-cache"], [-7200, "public, max-age=86400"]]) {
    const res = await respond(secs);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), cache, secs + " s");
    assert.equal(res.headers.get("content-type"), "image/svg+xml; charset=utf-8");
    assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; style-src 'unsafe-inline'");
    assert.equal(B.BADGE_CSP, "default-src 'none'; style-src 'unsafe-inline'");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal(res.headers.get("cross-origin-resource-policy"), "cross-origin");
    assert.equal(res.headers.get("x-robots-tag"), "noindex");
    assert.equal(res.headers.get("set-cookie"), null);
  }
  assert.ok((await (await respond(L, "?size=mini&theme=dark")).text()).includes(' height="28"'));
  let res = await get("/b/" + code + ".svg");
  assert.equal(res.status, 200);
  assert.ok((await res.text()).includes("Demo &lt;day&gt; &amp; &quot;night&quot;"));
  res = await get("/b/example.svg");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-cache");
  assert.ok((await res.text()).includes(">Demo day</text>"));
  for (const bad of ["/b/", "/b/zzz.svg", "/b/" + "a".repeat(2100) + ".svg", "/b/" + code, "/b/" + code + ".png", "/b/example"]) assert.equal((await get(bad)).status, 404, bad);
  assert.equal((await get("/b/" + code + ".svg", { method: "POST" })).status, 405);
  res = await get("/b/" + code + ".svg", { method: "HEAD" });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "");
  const src = readFileSync(join(root, "worker/badge.js"), "utf8");
  assert.doesNotMatch(src, /env\.(DB|PUSH|KV)|\.prepare\(|console\.log|fetch\(/, "it reads the address, draws, and keeps nothing");

  // The library and the command line write the snippets; private links have no live badge.
  assert.equal(R.liveBadgeURL(link), "https://remmynd.space/b/" + code + ".svg");
  assert.equal(R.liveBadgeURL(link + "/", { theme: "dark", size: "mini" }), "https://remmynd.space/b/" + code + ".svg?theme=dark&size=mini");
  assert.equal(R.liveBadgeURL("http://localhost:8787/r/" + code), "http://localhost:8787/b/" + code + ".svg", "self-hosted links keep their host");
  const alt = 'Demo <day> &amp; &quot;night&quot;, Sat 5 Dec, 6:00 PM IST. Tap to get reminded.';
  assert.equal(R.liveBadgeHTML(link), '<a href="' + link + '" target="_blank" rel="noopener">\n  <img src="https://remmynd.space/b/' + code + '.svg" alt="' + alt + '" width="360" height="96">\n</a>');
  assert.ok(R.liveBadgeHTML(link, { size: "mini", theme: "light" }).includes('.svg?theme=light&amp;size=mini" alt="') && R.liveBadgeHTML(link, { size: "mini" }).includes('" height="28">'));
  assert.equal(R.liveBadgeMarkdown(link), '[![Demo <day> & "night", Sat 5 Dec, 6:00 PM IST. Tap to get reminded.](https://remmynd.space/b/' + code + ".svg)](" + link + ")");
  assert.equal(R.discordLine(link), 'Demo <day> & "night" starts <t:1796473800:R> ' + link);
  const priv = R.createLink({ title: "x", start: "2026-12-05T18:00Z" }, { private: true });
  assert.throws(() => R.liveBadgeURL(priv), /Private links have no live badge/);
  assert.throws(() => R.liveBadgeHTML("https://example.com/hello"), /Not a remmynd shared link/);
  assert.equal(R.discordLine(priv), "x starts <t:1796493600:R> " + priv, "the Discord line works for any link");
  for (const f of ["liveBadgeURL", "liveBadgeHTML", "liveBadgeMarkdown", "discordLine"]) {
    assert.equal(typeof R.default[f], "function", f + " is on the default export");
    assert.match(readFileSync(join(root, "lib/remmynd.d.ts"), "utf8"), new RegExp("export function " + f + "\\("), f + " has types");
  }
  const cli = (...args) => execFileSync(process.execPath, [join(root, "bin/remmynd.js"), ...args], { encoding: "utf8" });
  const fail = (...args) => assert.throws(() => execFileSync(process.execPath, [join(root, "bin/remmynd.js"), ...args], { stdio: "pipe" }));
  const base = ["Demo day", "--at", "2026-12-05 18:00", "--tz", "Asia/Kolkata"];
  assert.ok(cli(...base, "--live-badge", "md").includes("](https://remmynd.space/b/"));
  const html = cli(...base, "--live-badge", "html", "--mini", "--dark");
  assert.ok(html.includes(".svg?theme=dark&amp;size=mini") && html.includes('height="28"'));
  assert.ok(cli(...base, "--discord").includes("Demo day starts <t:1796473800:R> https://remmynd.space/r/"));
  assert.ok(JSON.parse(cli(...base, "--live-badge", "md", "--discord", "--json")).discord.startsWith("Demo day starts <t:"));
  fail(...base, "--live-badge", "md", "--private");
  fail(...base, "--live-badge", "xml");
  assert.match(cli("--help"), /--live-badge <fmt>[\s\S]*--mini[\s\S]*--discord/);

  // In the app: a row under Share it opens a sheet that loads only when asked for.
  const app = readFileSync(join(root, "public/app.js"), "utf8"), index = readFileSync(join(root, "public/index.html"), "utf8");
  const lb = readFileSync(join(root, "public/livebadge.js"), "utf8"), lbcss = readFileSync(join(root, "public/livebadge.css"), "utf8");
  assert.ok(index.includes('<button type="button" class="row-link" id="f-live">The live badge<svg'));
  assert.ok(app.includes('import("/livebadge.js").then(x=>x.open(m.link,{copy,from:b}))'));
  assert.ok(!firstVisit({ cache: true }).some(f => /^livebadge\./.test(f)), "the first visit doesn't download it");
  assert.match(lb, /^import \{ liveBadgeURL, liveBadgeHTML, liveBadgeMarkdown, discordLine \} from "\/remmynd\.js";$/m);
  assert.doesNotMatch(lb, /fetch\(|XMLHttpRequest|WebSocket|sendBeacon/, "it sends nothing anywhere");
  assert.ok(lb.includes("Private links never reach our server, so they have no live badge."), "a private link is told why");
  assert.doesNotMatch(lbcss.replace(/\/\*[\s\S]*?\*\//g, ""), /#[0-9a-f]{3,8}\b|rgba?\(/i, "livebadge.css uses token names");

  // For hosts shows it live with three copy buttons; the docs explain it.
  const hosts = readFileSync(join(root, "public/hosts/index.html"), "utf8"), docs = readFileSync(join(root, "public/docs/index.html"), "utf8");
  assert.ok(hosts.includes('<div class="card" id="live-badge">') && hosts.includes('<h2 class="h3">The live badge</h2>'));
  assert.ok(hosts.includes('<img class="live-demo" src="/b/example.svg" alt="Example live badge: Demo day, counting down" width="360" height="96">'));
  assert.ok(hosts.includes('aria-label="Live badge HTML"') && hosts.includes('aria-label="Live badge Markdown"') && hosts.includes('data-copy>Copy for Discord</button>'));
  assert.ok(hosts.includes("Demo day starts &lt;t:1794569400:R&gt; https://remmynd.space/r/your-link"), "the Discord line is shown as text");
  assert.ok(docs.includes('<h2 id="live-badge">Live badge</h2>') && docs.includes('<a href="#live-badge">Live badge</a>'));
  assert.match(readFileSync(join(root, "public/site.js"), "utf8"), /const label = b\.textContent;[\s\S]*b\.textContent = label;/, "a copy button goes back to its own label");
});

test("qr: codes drawn on the device follow the standard", async () => {
  const { qrMatrix, qrSVG } = await import("../public/qr.js");
  const size = text => qrMatrix(text).length;
  // The smallest version that fits, at level M: 14 bytes fit version 1, 15 need version 2.
  assert.equal(size("12345678901234"), 21);
  assert.equal(size("123456789012345"), 25);
  const link = R.createLink({ title: "Demo day", start: "2026-11-13 17:00", timeZone: "Asia/Kolkata", location: "https://zoom.us/j/123" });
  for (const text of ["https://remmynd.space/", link, link + "?x=" + "a".repeat(300)]) {
    const m = qrMatrix(text), n = m.length, v = (n - 17) / 4;
    assert.ok(Number.isInteger(v) && v >= 1 && v <= 40, "a real version");
    // Finder patterns in three corners: a dark ring, a light ring, a dark 3x3 centre.
    for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      assert.equal(m[cy + dy][cx + dx], d !== 2, "finder at " + cx + "," + cy);
    }
    // Timing patterns between the finders, and the dark module.
    for (let i = 8; i < n - 8; i++) { assert.equal(m[6][i], i % 2 === 0); assert.equal(m[i][6], i % 2 === 0); }
    assert.equal(m[n - 8][8], true);
    // Format information: both copies agree, the BCH check holds, and it says level M.
    const a = [], b = [];
    for (let i = 0; i <= 5; i++) a.push(m[i][8]);
    a.push(m[7][8], m[8][8], m[8][7]);
    for (let i = 9; i < 15; i++) a.push(m[8][14 - i]);
    for (let i = 0; i < 8; i++) b.push(m[8][n - 1 - i]);
    for (let i = 8; i < 15; i++) b.push(m[n - 15 + i][8]);
    assert.deepEqual(a, b, "both copies of the format information match");
    const bits = a.reduce((x, on, i) => x | (on ? 1 << i : 0), 0) ^ 0x5412;
    let rem = bits >>> 10;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    assert.equal((bits >>> 10 << 10) | rem, bits, "format BCH");
    assert.equal(bits >>> 13, 0, "error correction level M");
    if (v >= 7) {
      let ver = 0;
      for (let i = 0; i < 18; i++) if (m[Math.floor(i / 3)][n - 11 + i % 3]) ver |= 1 << i;
      let r = ver >>> 12;
      for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1F25);
      assert.equal(ver >>> 12, v, "version information");
      assert.equal(ver, (v << 12) | r, "version BCH");
    }
  }
  assert.deepEqual(qrMatrix(link), qrMatrix(link), "the same link always draws the same code");
  assert.match(qrSVG(link, { label: 'Demo "day"' }), /^<svg class="qr" viewBox="0 0 \d+ \d+" role="img" aria-label="Demo &#34;day&#34;"/);
  assert.throws(() => qrMatrix("x".repeat(2400)), /Too long/);
  // Loaded only when asked for, and small: the spec allows 6 KB compressed for a QR routine.
  assert.ok(gzipSync(readFileSync(join(root, "public/qr.js"))).length < 6000, "qr.js under 6 KB compressed");
  const app = readFileSync(join(root, "public/app.js"), "utf8");
  assert.match(app, /await import\("\/qr\.js"\)/);
  assert.doesNotMatch(app, /^import .*qr\.js/m, "qr.js is not part of the first visit");
});

test("published badge files match the library", () => {
  assert.equal(readFileSync(join(root, "public/badge.svg"), "utf8"), R.badgeSVG());
  assert.equal(readFileSync(join(root, "public/badge-dark.svg"), "utf8"), R.badgeSVG({ theme: "dark" }));
  // The badge carries the moment ring in the 2.0 colours: amber on light, lime on dark.
  assert.match(R.badgeSVG(), /A8\.8 8\.8 0 1 1 [^"]+" stroke="#0E0F11"[^>]*\/><circle [^>]*fill="#F2A000"/);
  assert.match(R.badgeSVG({ theme: "dark" }), /fill="#17191D"[\s\S]*fill="#C8F53B"/);
  assert.equal(R.describeWhen(new Date("2026-11-13T11:30:00Z"), "Asia/Kolkata"), "Fri 13 Nov, 5:00 PM IST");
  assert.equal(R.describeWhen(new Date("2026-11-13T11:30:00Z")), "Fri 13 Nov, 11:30 AM UTC");
  assert.match(R.badgeMarkdown("https://remmynd.space/#abc"), /^\[!\[Remind me\]/);
});

test("CLI prints a working link", () => {
  const out = execFileSync(process.execPath, [join(root, "bin/remmynd.js"), "Demo", "day", "--at", "2026-12-05 18:00", "--tz", "Asia/Kolkata", "--json", "--badge", "md"], { encoding: "utf8" });
  const j = JSON.parse(out);
  assert.equal(R.decode(j.link).title, "Demo day");
  assert.match(j.link, /^https:\/\/remmynd\.space\/r\//);
  assert.match(j.badge, /badge\.svg/);
  const priv = execFileSync(process.execPath, [join(root, "bin/remmynd.js"), "Demo", "--at", "2026-12-05 18:00", "--tz", "UTC", "--private"], { encoding: "utf8" }).trim();
  assert.match(priv, /^https:\/\/remmynd\.space\/#/);
  assert.equal(R.decode(priv).title, "Demo");
});

test("package version matches the library", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(pkg.version, R.VERSION);
});

/* ---------- guards: the rules in section 3 of docs/v2/SPEC.md ---------- */

const SITE = "remmynd.space";
// Hosts a script in public/ may name, for links out only. The page never loads from them.
const LINK_OUT_HOSTS = new Set([
  "calls.remmynd.space", // remmynd Calls: Make it a video call opens it, a plain link
  SITE,                  // our own address: shared links and the badge snippet
  "calendar.google.com", // Google Calendar's add-event page
  "www.w3.org",          // the SVG namespace, never fetched
  "maps.apple.com",      // Directions to a place, on Apple devices
  "www.snapchat.com",    // Snapchat's share page, a plain link from the Story sheet (ADDENDUM-1: no script from Snap)
  "www.google.com",      // Directions to a place, elsewhere
]);
// <link rel> values that make the browser fetch the address.
const LOADING_RELS = new Set(["stylesheet", "preload", "modulepreload", "prefetch", "prerender", "preconnect", "dns-prefetch", "icon", "apple-touch-icon", "apple-touch-icon-precomposed", "apple-touch-startup-image", "mask-icon", "manifest"]);

// True when the browser would fetch this address from remmynd.space itself.
function sameSite(ref) {
  const r = ref.trim();
  if (/^(data|blob):/i.test(r) || !/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(r)) return true;
  try { const u = new URL(r, "https://" + SITE + "/"); return /^https?:$/.test(u.protocol) && u.hostname === SITE; } catch { return false; }
}

function attrs(s) {
  const out = {};
  for (const m of s.matchAll(/([^\s=/>"']+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g)) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  return out;
}
const srcset = v => v.split(",").map(s => s.trim().split(/\s+/)[0]).filter(Boolean);

// What a stylesheet fetches: url() and @import.
const cssLoads = css => [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/url\(\s*(["']?)([^"')]*)\1\s*\)|@import\s+(["'])([^"']+)\3/gi)]
  .map(m => ({ ref: m[2] ?? m[4], by: "css", file: true }));

// What a script fetches when the address is written as a plain string. "file" marks what a
// visit downloads (static imports, the service worker, src); the rest, dynamic import() included,
// are fetched only when needed.
function jsLoads(js) {
  const kinds = [
    [/\b(fetch|sendBeacon|EventSource|WebSocket|import)\s*\(\s*(["'`])([^"'`]*)\2/g, false],
    [/\b(importScripts|Worker|SharedWorker|register)\s*\(\s*(["'`])([^"'`]*)\2/g, true],
    [/\b(import|export)\b[^"'`;()]*?\bfrom\s*(["'`])([^"'`]*)\2/g, true],
    [/\b(import)\s*(["'`])([^"'`]*)\2/g, true],
    [/\.(src)\s*=\s*(["'`])([^"'`]*)\2/g, true],
  ];
  return kinds.flatMap(([re, file]) => [...js.matchAll(re)].map(m => ({ ref: m[3], by: m[1], file })));
}

// Replaces until nothing changes, so a comment or block hidden inside another can't survive one pass.
const untilStable = (s, re, to) => { let prev; do { prev = s; s = s.replace(re, to); } while (s !== prev); return s; };
const stripComments = s => untilStable(s, /<!--[\s\S]*?-->/g, "");
// An end tag may carry anything before its ">" ("</script >", "</script foo>") and any letter case.
const SCRIPT_BLOCK = /<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi;

// Inline script bodies of an HTML page (not JSON data blocks), or a whole script file.
function scriptsIn(file, text) {
  if (/\.m?js$/.test(file)) return [text];
  if (!/\.(html|svg)$/.test(file)) return [];
  return [...stripComments(text).matchAll(SCRIPT_BLOCK)]
    .filter(m => !/type\s*=\s*["']?[^"'\s>]*json/i.test(m[1])).map(m => m[2]);
}

// What a page or SVG fetches by itself. Markup written inside a script is not markup.
function markupLoads(file, html) {
  const out = scriptsIn(file, html).flatMap(jsLoads);
  html = untilStable(stripComments(html), /(<script\b[^>]*>)[\s\S]*?<\/script\b[^>]*>/gi, "$1");
  html = untilStable(html, /<style\b[^>]*>([\s\S]*?)<\/style\b[^>]*>/gi, (_, css) => { out.push(...cssLoads(css)); return ""; });
  for (const [, name, rest] of html.matchAll(/<([a-z][a-z0-9:-]*)\b([^>]*)>/gi)) {
    const tag = name.toLowerCase(), a = attrs(rest), add = (ref, at) => out.push({ ref, by: "<" + tag + " " + at + ">", file: true });
    if (a.style) cssLoads(a.style).forEach(l => add(l.ref, "style"));
    if (a.src && /^(script|img|iframe|frame|embed|video|audio|source|track|input)$/.test(tag)) add(a.src, "src");
    if (a.srcset && /^(img|source)$/.test(tag)) srcset(a.srcset).forEach(r => add(r, "srcset"));
    if (a.poster && tag === "video") add(a.poster, "poster");
    if (a.data && tag === "object") add(a.data, "data");
    if (a.href && tag === "base") add(a.href, "href");
    if (a.href && tag === "link" && (a.rel || "").toLowerCase().split(/\s+/).some(r => LOADING_RELS.has(r))) add(a.href, "href");
    if (a.imagesrcset && tag === "link") srcset(a.imagesrcset).forEach(r => add(r, "imagesrcset"));
    if (/^(image|use|feimage|script)$/.test(tag)) for (const k of ["href", "xlink:href"]) if (a[k]) add(a[k], k);
  }
  return out;
}

// Addresses in a web app manifest (icons, screenshots, start_url, scope, shortcuts).
function manifestLoads(text) {
  const out = [], walk = v => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) typeof x === "string" && /^(src|start_url|scope|url)$/.test(k) ? out.push({ ref: x, by: "manifest " + k, file: true }) : walk(x);
  };
  walk(JSON.parse(text));
  return out;
}

function loadsIn(file, text) {
  if (/\.css$/.test(file)) return cssLoads(text);
  if (/\.m?js$/.test(file)) return jsLoads(text);
  if (/\.(webmanifest|json)$/.test(file)) return manifestLoads(text);
  if (/\.(html|svg)$/.test(file)) return markupLoads(file, text);
  return [];
}

const TEXT = /\.(html|css|m?js|svg|webmanifest|json|txt|xml)$/;
const publicFiles = (d = "") => readdirSync(join(root, "public", d)).flatMap(f => statSync(join(root, "public", d, f)).isDirectory() ? publicFiles(join(d, f)) : [join(d, f)]);

test("no third parties: nothing in public/ loads from another host", () => {
  // The guard must catch what it guards against.
  const hostile = [
    ["a.html", '<script src="https://cdn.example.com/x.js"></script>'],
    ["a.html", '<link rel="stylesheet" href="//fonts.example.com/css">'],
    ["a.html", '<link rel="preconnect" href="https://fonts.example.com">'],
    ["a.html", '<img srcset="a.png 1x, https://img.example.com/b.png 2x">'],
    ["a.html", '<p style="background:url(https://img.example.com/c.png)"></p>'],
    ["a.html", '<script>fetch("https://api.example.com/hit")</script>'],
    ["a.css", '@import url("https://css.example.com/a.css");'],
    ["a.js", 'import x from "https://esm.example.com/y.js";'],
    ["a.js", 'navigator.sendBeacon("https://stats.example.com/b")'],
    ["a.svg", '<svg><image href="https://img.example.com/d.png"/></svg>'],
    ["a.webmanifest", '{"icons":[{"src":"https://img.example.com/i.png"}]}'],
    ["a.html", '<script>x</script ><img src="https://img.example.com/e.png">'],
    ["a.html", '<!--<!-- -->--><SCRIPT SRC="https://cdn.example.com/f.js"></SCRIPT>'],
  ];
  for (const [f, text] of hostile) assert.ok(loadsIn(f, text).some(l => !sameSite(l.ref)), "the guard misses " + text);
  const fine = '<a href="https://github.com/x">Source</a><link rel="canonical" href="https://remmynd.space/"><img src="icon.svg"><script>const s=\'<img src="https://x.example.com/b.svg">\'</script>';
  assert.deepEqual(loadsIn("b.html", fine).filter(l => !sameSite(l.ref)), [], "links out, and markup inside a script string, are allowed");

  const problems = [];
  for (const f of publicFiles().filter(f => TEXT.test(f))) {
    const text = readFileSync(join(root, "public", f), "utf8");
    for (const l of loadsIn(f, text)) if (!sameSite(l.ref)) problems.push(f + ": " + l.by + " loads " + l.ref + " (self-host it instead)");
    for (const js of scriptsIn(f, text)) {
      for (const m of js.matchAll(/\bhttps?:\/\/([a-z0-9.-]+)|["'`]\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)) {
        const host = (m[1] ?? m[2]).toLowerCase();
        if (!LINK_OUT_HOSTS.has(host)) problems.push(f + ": a script names " + host + " (add it to LINK_OUT_HOSTS only if it is a link out)");
      }
    }
  }
  assert.deepEqual(problems, []);
});

// Bytes on the wire. Text counts gzipped (a little larger than the brotli Cloudflare usually
// serves); fonts and images are already compressed and count as they are.
const wireSize = f => { const b = readFileSync(join(root, "public", f)); return TEXT.test(f) ? gzipSync(b).length : b.length; };

// The files a first visit downloads: index.html and everything it loads by itself
// (stylesheets, fonts, scripts and their imports, icons, the manifest, the service worker),
// plus, with cache, what the service worker stores when it installs on that same visit.
function firstVisit({ cache }) {
  const seen = new Set(), queue = ["index.html"];
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f)) continue;
    assert.ok(existsSync(join(root, "public", f)), "a first visit asks for " + f + ", which isn't in public/");
    seen.add(f);
    // Manifest icons are fetched when the app is installed; the service worker caches them anyway.
    if (!TEXT.test(f) || /\.(webmanifest|json)$/.test(f)) continue;
    const text = readFileSync(join(root, "public", f), "utf8");
    const refs = loadsIn(f, text).filter(l => l.file).map(l => l.ref);
    if (f === "sw.js" && cache) {
      const shell = /const SHELL\s*=\s*\[([^\]]*)\]/.exec(text);
      assert.ok(shell, "sw.js lists the files it caches in const SHELL = [...]");
      refs.push(...[...shell[1].matchAll(/["']([^"']+)["']/g)].map(m => m[1]));
    }
    for (const r of refs) {
      if (!sameSite(r) || /^(data:|blob:|#)/i.test(r.trim())) continue;
      let p = decodeURIComponent(new URL(r, "https://" + SITE + "/" + f).pathname);
      if (p.endsWith("/")) p += "index.html";
      queue.push(p.slice(1));
    }
  }
  return [...seen].sort();
}

test("size budgets: app code under 75 KB, first visit under 150 KB", t => {
  const KB = 1000; // the stricter reading
  const sum = files => files.reduce((n, f) => n + wireSize(f), 0);
  const all = firstVisit({ cache: true }), page = firstVisit({ cache: false });
  for (const f of ["index.html", "app.css", "push.js", "sw.js", "fonts/geist-5.3-latin.woff2", "fonts/geist-mono-5.3-latin.woff2"]) assert.ok(all.includes(f), "the first visit includes " + f);
  const code = all.filter(f => /\.(html|css|m?js)$/.test(f));
  const k = n => (n / KB).toFixed(1) + " KB";
  t.diagnostic("app code " + k(sum(code)) + " (" + code.join(", ") + ")");
  t.diagnostic("first visit " + k(sum(all)) + ": the page " + k(sum(page)) + ", the service worker's cache adds " + k(sum(all) - sum(page)));
  assert.ok(sum(code) < 75 * KB, "app code is " + k(sum(code)) + ", over the 75 KB budget");
  assert.ok(sum(all) < 150 * KB, "the first visit is " + k(sum(all)) + ", over the 150 KB budget");
});

test("public/remmynd.js is the library, byte for byte", () => {
  assert.ok(readFileSync(join(root, "public/remmynd.js")).equals(readFileSync(join(root, "lib/remmynd.js"))),
    "public/remmynd.js differs from lib/remmynd.js. Copy it: cp lib/remmynd.js public/remmynd.js");
});

test("no logs: wrangler.toml keeps Workers observability off", () => {
  const toml = readFileSync(join(root, "wrangler.toml"), "utf8").replace(/#.*$/gm, "");
  const table = /^\[observability\][ \t]*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(toml);
  assert.ok(table, "wrangler.toml has an [observability] table");
  assert.match(table[1], /^\s*enabled\s*=\s*false\s*$/m, "[observability] says enabled = false");
  assert.doesNotMatch(toml, /^\s*\[\[?(observability\.|tail_consumers)/m, "no observability sub-tables or tail consumers");
  assert.doesNotMatch(toml, /^\s*(observability\s*=|head_sampling_rate|invocation_logs|logpush|tail_consumers)\b/m, "no other logging settings");
});

// Every tracked file (or every file on disk when git isn't available), except the test folder.
function repoFiles() {
  const skip = new Set([".git", "node_modules", "test", ".wrangler"]);
  const walk = d => readdirSync(d).flatMap(f => skip.has(f) ? [] : statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]);
  try { return execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean).map(f => join(root, f)); }
  catch { return walk(root); }
}

test("repository credits zoof04 only", () => {
  const files = repoFiles();
  // Other product and tool names must not appear anywhere in the repository.
  const banned = new RegExp([["sig", "ship"], ["cla", "ude"], ["anth", "ropic"]].map(p => p.join("")).join("|"), "i");
  for (const f of files) {
    if (/\.(png|ico)$/.test(f) || f.startsWith(join(root, "test"))) continue;
    assert.ok(!banned.test(readFileSync(f, "utf8")), "unexpected mention in " + f);
  }
});

test("ticket: ring, host time and length, the Held chime, view transitions and two panes", () => {
  const app = readFileSync(join(root, "public/app.js"), "utf8"), css = readFileSync(join(root, "public/app.css"), "utf8");
  const pick = name => app.split("\n").find(l => l.startsWith("const " + name + "="));
  const lengthText = new Function(pick("lengthText") + "; return lengthText;")();
  assert.deepEqual([15, 30, 60, 90, 120, 150].map(lengthText), ["15 min", "30 min", "1 hour", "1 h 30 min", "2 hours", "2 h 30 min"]);
  assert.match(app, /^import \{ ringSVG, ringLabel \} from "\/ring\.js";$/m);
  for (const part of ['<span class="label">Reminder</span>', 't-from">from ', '<div class="t-when">', 'your time · ', '<span class="label">Host time</span>', '<span class="label">Length</span>', 'id="sleep"'])
    assert.ok(app.includes(part), "the ticket has " + part);
  // Held: the chime is 659 Hz then 988 Hz, 90 ms each, after the 320 ms close, with an off switch kept in rm:sound.
  assert.match(app, /\[\[659,0\],\[988,\.09\]\]/);
  assert.match(app, /setTimeout\(chime,320\)/);
  assert.match(app, /localStorage\.getItem\("rm:sound"\)!=="off"/);
  assert.match(readFileSync(join(root, "public/index.html"), "utf8"), /data-sound="on"[^>]*>On<\/button><button type="button" data-sound="off"[^>]*>Off</);
  // Line to ticket uses a same-document view transition, with a plain swap where there is none or motion is reduced.
  assert.match(app, /function swap\(fn\)\{if\(document\.startViewTransition&&!STILL\.matches\)\{const t=document\.startViewTransition\(fn\);t\.ready\.catch\(\(\)=>\{\}\);t\.finished\.catch\(\(\)=>\{\}\);\}else fn\(\);\}/);
  assert.match(app, /matchMedia\("\(prefers-reduced-motion: reduce\)"\)/);
  // Two panes from 960 px: the maker on the left, the ticket on the right.
  assert.match(css, /@media \(min-width:960px\)\{[^@]*#home:not\(\[hidden\]\)\{display:grid;grid-template-columns:minmax\(0,1fr\) minmax\(0,460px\)/);
  assert.match(css, /@media \(max-width:959px\)\{[^@]*\.maker\{display:contents\}/);
});

test("words: the maker uses the spec's wording", () => {
  const html = readFileSync(join(root, "public/index.html"), "utf8");
  const app = readFileSync(join(root, "public/app.js"), "utf8");
  for (const w of ["Reminders that make sure it happens.",
    "Write it in one line and share the link. Anyone who taps it is reminded in layers and followed through until it's done. No account needed.",
    ">New reminder<", 'placeholder="Demo day Fri 5pm zoom.us/j/123"', "Private link", "Keeps the title and time out of link previews.",
    "A free tool by <a href=\"https://zoof04.com\">Zoof04 Inc.</a> MIT licence."]) assert.ok(html.includes(w), "index.html says: " + w);
  for (const w of ["Enter makes the link", "Not a link yet. Press Enter to make it.", "Held. You\\'re set.", "Your reminder stack", "Nudge me until I\\'m in",
    "Up to 3 nudges, 10 minutes apart.", "Sign in to get it by email too", "More ways to be reminded", ". Confirm there.", "Calendar and a notification on this "]) assert.ok(app.includes(w), "app.js says: " + w);
  assert.match(app, /CAL_NAME=\{apple:"Apple Calendar",google:"Google Calendar",outlook:"Outlook"\}/, "Sent to Apple Calendar. Confirm there. (and Google or Outlook)");
  assert.doesNotMatch(app, /Added to (Apple|Google)/, "never claim it was added");
  // Talk (ADDENDUM-1, section 5). It retires the 2.0 check "no microphone in 2.0".
  for (const [f, w] of [["public/index.html", 'aria-label="Talk"'], ["public/talk.js", "Listening. Pause to finish."], ["public/index.html", "Heard: “"], ["public/index.html", ">Fix<"],
    ["public/talk.js", "Say when, like “Friday 5 pm”."], ["public/talk.js", "Say a time, or press Enter for "], ["public/app.js", "Type it, or use your keyboard\'s mic."],
    ["public/talk.js", "The mic is blocked for this site. You can still type."], ["public/talk.js", "Speech needs a connection in this browser. You can still type."]]) assert.ok(readFileSync(join(root, f), "utf8").includes(w), f + " says: " + w);
  // The Story card (ADDENDUM-1, section 5 and slice 3).
  for (const [f, w] of [["public/index.html", "</svg>Story\n"], ["public/story.js", "Card ready. The link is copied."], ["public/story.js", "Share the card"], ["public/story.js", "Save picture"],
    ["public/story.js", "Tap the link to get reminded"], ["public/story.js", "I'm in."], ["public/story.js", "1. In your Story, add the Link sticker and paste."],
    ["public/story.js", "2. If you like, add the Countdown sticker and set it to "], ["public/story.js", "In Snapchat, attach the link with the paperclip."], ["public/story.js", " It is copied."],
    ["public/app.js", "Add to story"], ["public/app.js", "Pass it on"],
    ["public/index.html", ">Show how many are in<"], ["public/index.html", ">Adds a public count to this reminder. One number, nothing about who.<"], ["lib/remmynd.js", 'n + " in"'], ["lib/remmynd.js", '" · First ten"'],
    ["public/story.js", '"Last call"'], ["public/story.js", "Share your year"], ["public/app.js", "Starts tomorrow. Post a card?"], ["public/app.js", "Starts today. Post a card?"], ["public/app.js", "Starts in an hour. Post a card?"]]) assert.ok(readFileSync(join(root, f), "utf8").includes(w), f + " says: " + w);
  // The live badge (ADDENDUM-1, section 5).
  for (const [f, w] of [["public/index.html", ">The live badge<"], ["public/livebadge.js", "The live badge"], ["public/livebadge.js", "Copy for Discord"], ["lib/remmynd.js", ". Tap to get reminded."], ["public/hosts/index.html", "The live badge"], ["worker/embed.js", "Scan to get reminded"], ["public/clock.js", '"Live now"'], ["public/clock.js", '"Ended"']]) assert.ok(readFileSync(join(root, f), "utf8").includes(w), f + " says: " + w);
});

test("privacy and free wording match the approved text", () => {
  const approved = "Your reminder lives in the link and on your device. For phone alerts we keep only an anonymous ping time, deleted once it's sent.";
  for (const f of ["README.md", "docs/PRINCIPLES.md", "public/index.html", "public/privacy/index.html"]) {
    assert.ok(readFileSync(join(root, f), "utf8").includes(approved), f + " uses the approved privacy sentence");
  }
  const principles = readFileSync(join(root, "docs/PRINCIPLES.md"), "utf8");
  assert.ok(principles.includes("## 2. Free, no account needed, no tracking"), "principle 2 title");
  // Optional sign-in, in the owner's approved words, everywhere privacy is described.
  const signin = "If you sign in, we keep your email address and your reminders so they sync across your devices and can be emailed to you. Private links stay on your device. Delete it all any time.";
  for (const f of ["README.md", "docs/PRINCIPLES.md", "public/privacy/index.html"]) assert.ok(readFileSync(join(root, f), "utf8").includes(signin), f + " explains what signing in keeps");
  assert.ok(readFileSync(join(root, "public/privacy/index.html"), "utf8").includes("delivered by <a href=\"https://resend.com/legal/privacy-policy\">Resend</a>"), "the privacy page names who delivers the emails");
  // The count, in the owner's words (ADDENDUM-1, sentences 1 and 2).
  const counts = "If the host turns on the counter, we also keep one number for that reminder: how many people tapped Remind me. No names, no devices. It is deleted 30 days after the event.";
  assert.ok(readFileSync(join(root, "public/privacy/index.html"), "utf8").includes('<h2 id="counts">Counts</h2>\n    <p>' + counts + "</p>"), "the privacy page has Counts");
  for (const f of ["README.md", "docs/PRINCIPLES.md", "public/open/index.html"]) assert.ok(readFileSync(join(root, f), "utf8").includes(signin + " " + counts), f + " says what a count keeps, with the rest");
  assert.ok(principles.includes('| Analytics or click tracking. One exception: a host can switch on a public count for one reminder. It is one number, shown to everyone, with nothing about who. | Breaks "no tracking" |'), "PRINCIPLES: the one exception");
  // Talk, in the owner's words (ADDENDUM-1, sentence 3): on the privacy page, and under the bar the first time.
  const talking = "If you use the mic, your browser turns your speech into text, and it may send the sound to its maker to do that. remmynd never receives your voice.";
  assert.ok(readFileSync(join(root, "public/privacy/index.html"), "utf8").includes('<h2 id="talking">Talking</h2>\n    <p>' + talking + "</p>"), "the privacy page has Talking");
  assert.ok(readFileSync(join(root, "public/talk.js"), "utf8").includes('const NOTE = "' + talking + '";'), "Talk shows it on first use");
  for (const f of repoFiles()) {
    if (/\.(png|ico|woff2)$/.test(f) || f.startsWith(join(root, "test")) || f.includes(join("docs", "v2")) || f.endsWith("CHANGELOG.md")) continue;
    assert.doesNotMatch(readFileSync(f, "utf8"), /no sign-up|No account on either side/i, f + " still promises no sign-up");
  }
  assert.ok(principles.includes('"Reminders that make sure it happens."'), "principle 5 states the aim");
  // Retired promises. The 2.0 spec in docs/v2 quotes them only to retire them.
  const retired = /nothing stored|no "?pro"? tier|is a phase/i;
  for (const f of repoFiles()) {
    if (/\.(png|ico)$/.test(f) || f.startsWith(join(root, "test")) || f.startsWith(join(root, "docs", "v2"))) continue;
    assert.ok(!retired.test(readFileSync(f, "utf8")), "retired wording in " + f);
  }
});

test("git history credits zoof04 only", { skip: !existsGit() }, () => {
  const log = execFileSync("git", ["log", "--format=%an%n%ae%n%B"], { cwd: root, encoding: "utf8" });
  const banned = new RegExp([["cla", "ude"], ["anth", "ropic"]].map(p => p.join("")).join("|"), "i");
  assert.ok(!banned.test(log), "a commit message or author mentions another tool");
});

function existsGit() {
  try { execFileSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: root, stdio: "ignore" }); return true; } catch { return false; }
}

/* ---------- push notifications ---------- */
function mockDB() {
  const rows = new Map();
  const exec = (sql, a) => {
    sql = sql.replace(/\s+/g, " ").trim();
    const all = [...rows.values()];
    if (sql.startsWith("SELECT COUNT(*) AS n FROM pings WHERE endpoint = ?")) return { results: [{ n: all.filter(r => r.endpoint === a[0]).length }] };
    if (sql.startsWith("INSERT OR REPLACE INTO pings")) { rows.set(a[0], { id: a[0], endpoint: a[1], at: a[2], created: a[3] }); return { results: [] }; }
    if (sql === "DELETE FROM pings WHERE id = ? AND endpoint = ?") { const r = rows.get(a[0]); if (r && r.endpoint === a[1]) rows.delete(a[0]); return { results: [] }; }
    if (sql.startsWith("SELECT id, endpoint, at FROM pings WHERE at <= ?")) return { results: all.filter(r => r.at <= a[0]).sort((x, y) => x.at - y.at) };
    if (sql === "DELETE FROM pings WHERE endpoint = ?") { all.filter(r => r.endpoint === a[0]).forEach(r => rows.delete(r.id)); return { results: [] }; }
    if (sql === "DELETE FROM pings WHERE id = ?") { rows.delete(a[0]); return { results: [] }; }
    if (sql === "DELETE FROM pings WHERE at < ?") { all.filter(r => r.at < a[0]).forEach(r => rows.delete(r.id)); return { results: [] }; }
    throw new Error("unexpected SQL: " + sql);
  };
  const prepare = sql => ({ bind: (...a) => ({ run: async () => exec(sql, a), all: async () => exec(sql, a), first: async () => exec(sql, a).results[0] }) });
  return { rows, prepare, batch: async stmts => Promise.all(stmts.map(s => s.run())) };
}

async function vapidEnv() {
  const { generateKeyPairSync } = await import("node:crypto");
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = privateKey.export({ format: "jwk" });
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]).toString("base64url");
  return { env: { DB: mockDB(), VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_JWK: JSON.stringify(jwk), VAPID_SUBJECT: "mailto:connect@zoof04.com" }, publicJwk: publicKey.export({ format: "jwk" }) };
}

test("push: schedule, cancel and reject bad input", async () => {
  const worker = (await import("../worker/index.js")).default;
  const { env } = await vapidEnv();
  env.ASSETS = { fetch: () => new Response("static") };
  const endpoint = "https://fcm.googleapis.com/fcm/send/abc123";
  const req = (path, body, headers = {}) => worker.fetch(new Request("https://remmynd.space" + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), env);
  const now = Date.now();

  const key = await worker.fetch(new Request("https://remmynd.space/push/key"), env);
  assert.equal((await key.json()).key, env.VAPID_PUBLIC_KEY);

  const ok = await req("/push/schedule", { endpoint, pings: [{ id: "aaaaaaaaaaaa", at: now + 3600e3 }, { id: "bbbbbbbbbbbb", at: now + 7200e3 }] });
  assert.equal(ok.status, 200);
  assert.equal(env.DB.rows.size, 2);
  assert.deepEqual(Object.keys([...env.DB.rows.values()][0]).sort(), ["at", "created", "endpoint", "id"], "only id, endpoint and times are stored");

  assert.equal((await req("/push/schedule", { endpoint: "https://evil.example/push", pings: [{ id: "cccccccccccc", at: now + 1e5 }] })).status, 400, "unknown push host rejected");
  assert.equal((await req("/push/schedule", { endpoint, pings: [{ id: "x", at: now + 1e5 }] })).status, 400, "short id rejected");
  assert.equal((await req("/push/schedule", { endpoint, pings: [{ id: "dddddddddddd", at: now + 500 * 864e5 }] })).status, 400, "too far ahead rejected");
  assert.equal((await req("/push/schedule", { endpoint, pings: [{ id: "eeeeeeeeeeee", at: now + 1e5 }] }, { origin: "https://evil.example" })).status, 403, "cross-site rejected");

  await req("/push/cancel", { endpoint: "https://fcm.googleapis.com/fcm/send/someone-else", ids: ["aaaaaaaaaaaa"] });
  assert.equal(env.DB.rows.size, 2, "another device can't cancel your pings");
  await req("/push/cancel", { endpoint, ids: ["aaaaaaaaaaaa"] });
  assert.equal(env.DB.rows.size, 1);

  const off = await worker.fetch(new Request("https://remmynd.space/push/key"), { ASSETS: env.ASSETS });
  assert.equal(off.status, 503, "key route says when push isn't set up");
});

test("push: VAPID signature verifies with the public key", async () => {
  const { vapidAuthorization } = await import("../worker/push.js");
  const { env, publicJwk } = await vapidEnv();
  const auth = await vapidAuthorization("https://web.push.apple.com/abc", env);
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(auth);
  assert.ok(m, "header shape");
  assert.equal(m[4], env.VAPID_PUBLIC_KEY);
  const claims = JSON.parse(Buffer.from(m[2], "base64url"));
  assert.equal(claims.aud, "https://web.push.apple.com");
  assert.equal(claims.sub, "mailto:connect@zoof04.com");
  const key = await crypto.subtle.importKey("jwk", publicJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, Buffer.from(m[3], "base64url"), new TextEncoder().encode(m[1] + "." + m[2]));
  assert.ok(valid, "signature is valid ES256");
});

test("push: due pings are sent once per device, then deleted", async () => {
  const { sendDuePings } = await import("../worker/push.js");
  const { env } = await vapidEnv();
  const now = Date.now();
  const add = (id, endpoint, at) => env.DB.rows.set(id, { id, endpoint, at, created: now });
  add("due-1-aaaaaa", "https://fcm.googleapis.com/a", now - 1000);
  add("due-2-aaaaaa", "https://fcm.googleapis.com/a", now);
  add("later-aaaaaa", "https://fcm.googleapis.com/a", now + 3600e3);
  add("gone-aaaaaaa", "https://web.push.apple.com/gone", now);
  add("gone-later-a", "https://web.push.apple.com/gone", now + 3600e3);
  const calls = [];
  const send = async endpoint => { calls.push(endpoint); return endpoint.endsWith("/gone") ? 410 : 201; };
  const r = await sendDuePings(env, now, send);
  assert.equal(r.sent, 1);
  assert.deepEqual(calls.sort(), ["https://fcm.googleapis.com/a", "https://web.push.apple.com/gone"], "one push per device");
  assert.deepEqual([...env.DB.rows.keys()], ["later-aaaaaa"], "sent and expired-device rows are gone");
});

test("push client script parses", () => {
  const src = readFileSync(join(root, "public/push.js"), "utf8");
  assert.doesNotThrow(() => new Function(src));
});

test("service worker: an empty push shows what's due, from on-device data only", async () => {
  const vm = await import("node:vm");
  const src = readFileSync(join(root, "public/sw.js"), "utf8");
  const now = Date.now();
  const data = new Map();
  const seed = a => data.set(a.id, { ...a });
  const base = { rkey: "k1", title: "Demo day", start: now + 3600e3, place: "https://lu.ma/demo", share: "https://remmynd.space/#abc", shown: false };
  seed({ ...base, id: "before-1", at: now - 1000, kind: "before" });
  seed({ ...base, id: "start-1", at: now + 3600e3, kind: "start" });
  const store = {
    getAll() { const r = {}; queueMicrotask(() => { r.result = [...data.values()].map(x => ({ ...x })); }); return r; },
    put(a) { data.set(a.id, { ...a }); return {}; }, delete(id) { data.delete(id); return {}; }, createIndex() {}
  };
  const db = { transaction() { const t = { objectStore: () => store }; setTimeout(() => t.oncomplete && t.oncomplete(), 0); return t; }, createObjectStore: () => store };
  const indexedDB = { open() { const q = {}; setTimeout(() => { q.result = db; q.onsuccess && q.onsuccess(); }, 0); return q; } };
  const shown = [], listeners = {};
  const ctx = {
    indexedDB, crypto, btoa, atob, URL, fetch: async () => ({}), caches: {}, location: { origin: "https://remmynd.space" },
    Notification: { prototype: { actions: null }, maxActions: 2 }, console,
    self: { addEventListener: (t, f) => { listeners[t] = f; }, navigator: {}, clients: {},
      registration: { showNotification: async (title, opts) => { shown.push({ title, ...opts }); }, pushManager: { getSubscription: async () => null } } }
  };
  ctx.importScripts = (...files) => files.forEach(f => vm.runInContext(readFileSync(join(root, "public", f.replace(/^\//, "")), "utf8"), ctx));
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const push = async () => { let p; listeners.push({ waitUntil: x => { p = x; } }); await p; };

  await push();
  assert.equal(shown.length, 1, "only the due alert is shown");
  assert.equal(shown[0].title, "Demo day starts in 1 hour");
  assert.match(shown[0].body, /lu\.ma\/demo/);
  assert.equal(JSON.stringify(shown[0].actions.map(a => a.title)), JSON.stringify(["Snooze 10 min", "Open"]));
  assert.equal(shown[0].data.url, "https://remmynd.space/#abc", "1-hour alert opens the reminder");
  assert.equal(shown[0].badge, "/badge-mono-96.png");
  assert.equal(data.get("before-1").shown, true, "marked as shown");

  shown.length = 0;
  data.set("start-1", { ...data.get("start-1"), at: now - 500 });
  await push();
  assert.equal(shown[0].title, "Demo day is starting now");
  assert.equal(shown[0].data.url, "https://lu.ma/demo", "start alert opens the event link");
  assert.equal(shown[0].requireInteraction, true);

  shown.length = 0;
  await push();
  assert.equal(shown.length, 1);
  assert.equal(shown[0].title, "remmynd", "a push with nothing due still shows something (iPhone requires it)");
});

test("service worker: /r/ pages are never cached, and offline pages get the shell", async () => {
  const vm = await import("node:vm");
  const src = readFileSync(join(root, "public/sw.js"), "utf8");
  const stored = new Map();
  let online = true;
  const cache = { put: async (k, v) => { stored.set(typeof k === "string" ? k : k.url, v); }, addAll: async () => {} };
  const caches = { open: async () => cache, match: async k => stored.get(typeof k === "string" ? k : k.url) || undefined, keys: async () => [] };
  const fetch = async req => { if (!online) throw new TypeError("offline"); return new Response("page " + new URL(req.url).pathname); };
  const listeners = {};
  const ctx = {
    URL, Response, fetch, caches, console, setTimeout, indexedDB: {}, crypto, btoa, atob,
    location: { origin: "https://remmynd.space" }, Notification: { prototype: { actions: null }, maxActions: 2 },
    self: { addEventListener: (t, f) => { listeners[t] = f; }, navigator: {}, clients: {}, registration: {} }
  };
  ctx.importScripts = (...files) => files.forEach(f => vm.runInContext(readFileSync(join(root, "public", f.replace(/^\//, "")), "utf8"), ctx));
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const open = async path => {
    let p;
    listeners.fetch({ request: { url: "https://remmynd.space" + path, method: "GET", mode: "navigate" }, respondWith: x => { p = x; } });
    const res = await p;
    await new Promise(r => setTimeout(r, 0));
    return res;
  };
  await open("/r/eyJ0IjoiRGVtbyJ9");
  assert.equal(stored.size, 0, "a /r/ page, with its preview tags, is not stored");
  await open("/new?t=Demo&at=2026-12-05T18:00");
  assert.equal(stored.size, 0, "nor is a /new page");
  await open("/");
  assert.ok(stored.has("./index.html"), "the plain shell is stored");
  online = false;
  assert.equal(await (await open("/r/eyJ0IjoiRGVtbyJ9")).text(), "page /", "offline, a /r/ link opens the cached shell");
});

// A small in-memory IndexedDB: versions, upgrades, stores keyed by keyPath, getAll/put/delete.
function fakeIndexedDB(state) {
  const store = name => ({
    createIndex() {},
    put(v) { const st = state.stores[name]; st.rows.set(v[st.keyPath], v); return {}; },
    delete(k) { state.stores[name].rows.delete(k); return {}; },
    getAll() { const r = {}; setTimeout(() => { r.result = [...state.stores[name].rows.values()]; r.onsuccess && r.onsuccess({ target: r }); }, 0); return r; }
  });
  const db = {
    objectStoreNames: { contains: n => n in state.stores },
    createObjectStore(n, { keyPath }) { state.stores[n] = { keyPath, rows: new Map() }; return store(n); },
    transaction(n) { const t = { objectStore: () => store(n) }; setTimeout(() => t.oncomplete && t.oncomplete(), 5); return t; },
    close() {}
  };
  return { open(name, version) {
    const q = {};
    setTimeout(() => {
      q.result = db;
      if (version > state.version) { const oldVersion = state.version; state.version = version; q.transaction = { objectStore: store }; q.onupgradeneeded({ oldVersion }); }
      setTimeout(() => q.onsuccess(), 2);
    }, 0);
    return q;
  } };
}

test("on-device storage: version 3 adds reminders, links and chats, built from version 1 alerts", async () => {
  const vm = await import("node:vm");
  const load = state => { const ctx = { indexedDB: fakeIndexedDB(state), setTimeout, self: {} }; vm.createContext(ctx); vm.runInContext(readFileSync(join(root, "public/db.js"), "utf8"), ctx); return ctx.self.remmyndDB; };
  const alert = (id, rkey, kind) => ({ id, rkey, kind, title: rkey === "k1" ? "Demo day" : "Call Mum", start: 1798000000000, place: "https://lu.ma/demo", share: "https://remmynd.space/r/" + rkey, shown: false, at: 1797996400000 });
  const v1 = { version: 1, stores: { alerts: { keyPath: "id", rows: new Map([["a1", alert("a1", "k1", "before")], ["a2", alert("a2", "k1", "start")], ["a3", alert("a3", "k2", "start")]]) } } };
  const DB = load(v1);
  const reminders = await DB.getAll("reminders");
  assert.equal(v1.version, 3);
  assert.deepEqual(reminders.map(r => r.rkey).sort(), ["k1", "k2"], "one reminder per rkey");
  const k1 = reminders.find(r => r.rkey === "k1");
  assert.deepEqual([k1.title, k1.place, k1.share, k1.state, k1.nudge], ["Demo day", "https://lu.ma/demo", "https://remmynd.space/r/k1", "held", false]);
  assert.equal((await DB.getAll("alerts")).length, 3, "alerts are kept");
  await DB.put("links", { share: "https://remmynd.space/r/x", title: "Demo day", start: 1798000000000, createdAt: 1, private: false });
  assert.deepEqual((await DB.getAll("links")).map(l => l.share), ["https://remmynd.space/r/x"]);
  // A first visit gets all four stores, empty.
  const fresh = { version: 0, stores: {} };
  const DB2 = load(fresh);
  assert.deepEqual(await DB2.getAll("reminders"), []);
  assert.deepEqual(Object.keys(fresh.stores).sort(), ["alerts", "chats", "links", "reminders"]);
  // Nothing else opens the database: push.js and sw.js go through db.js.
  for (const f of ["push.js", "sw.js", "app.js"]) assert.doesNotMatch(readFileSync(join(root, "public", f), "utf8"), /indexedDB\.open/, f + " opens IndexedDB itself");
});

// Run public/push.js against stand-ins for the browser: permission, push, storage and the server.
function loadPush(vm, src, { permission = "granted", ask = "granted", push = true, ios = false } = {}) {
  const alerts = new Map(), posts = [];
  const state = { asked: false };
  const Notification = { permission, requestPermission: () => { state.asked = true; Notification.permission = ask; return Promise.resolve(ask); } };
  let subscribed = null;
  const reg = { pushManager: { getSubscription: async () => subscribed, subscribe: async () => (subscribed = { endpoint: "https://fcm.googleapis.com/fcm/send/abc" }) } };
  const ctx = {
    crypto, btoa, atob, console, setTimeout, Promise, Uint8Array, JSON,
    navigator: { userAgent: ios ? "iPhone" : "Mozilla/5.0", maxTouchPoints: 0, ...(push ? { serviceWorker: { ready: Promise.resolve(reg) } } : {}) },
    document: { querySelector: () => null },
    fetch: async (path, opts) => { if (path === "/push/key") return { ok: true, json: async () => ({ key: "BL1wKLc" }) }; posts.push([path, JSON.parse(opts.body)]); return { ok: true, json: async () => ({ ok: true }) }; },
    remmyndDB: {
      getAll: async () => [...alerts.values()],
      putMany: async (_, list) => list.forEach(a => alerts.set(a.id, a)),
      delMany: async (_, ids) => ids.forEach(id => alerts.delete(id))
    },
    __rm: { OWN: true, IOS: ios, STANDALONE: false, TZ: "Asia/Kolkata", openSheet() {}, toast() {}, fShort: d => d.toISOString().slice(11, 16) },
    addEventListener() {}
  };
  if (push) { ctx.PushManager = function () {}; ctx.Notification = Notification; }
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return { push: ctx.__rmPush, alerts, posts, state };
}

test("stack: Remind me turns on notifications inside the tap, and the Notification row says where things stand", async () => {
  const vm = await import("node:vm");
  const src = readFileSync(join(root, "public/push.js"), "utf8");
  const load = opts => loadPush(vm, src, opts);
  const el = () => ({ isConnected: true, innerHTML: "", querySelector: () => ({ addEventListener() {} }) });
  const day = { r: { t: "Demo day", l: "https://lu.ma/demo" }, start: new Date(Date.now() + 2 * 864e5), share: "https://remmynd.space/r/x", morningAt: null };

  // Allowed already: two alerts, scheduled as two anonymous pings, and the row says so.
  let t = load(), d = { ...day, el: el() };
  await t.push.remind(d);
  assert.deepEqual([...t.alerts.values()].map(a => a.kind).sort(), ["before", "check", "start"]);
  assert.equal(t.posts.length, 1);
  assert.equal(t.posts[0][0], "/push/schedule");
  assert.deepEqual(Object.keys(t.posts[0][1].pings[0]).sort(), ["at", "id"], "the server gets an id and a time, nothing about the event");
  assert.match(d.el.innerHTML, /1 hour before, and at the start/);
  assert.match(d.el.innerHTML, /Notifications on\. Turn them off/);
  await t.push.remind(d);
  assert.equal(t.alerts.size, 3, "holding twice doesn't double the alerts");

  // Not asked yet: the prompt starts inside the tap, before anything is awaited.
  t = load({ permission: "default" }); d = { ...day, el: el() };
  const pending = t.push.remind(d);
  assert.equal(t.state.asked, true, "permission is asked synchronously");
  await pending;
  assert.equal(t.alerts.size, 3);

  // Said no: nothing is scheduled, and the row says where it's blocked.
  t = load({ permission: "default", ask: "denied" }); d = { ...day, el: el() };
  await t.push.remind(d);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(t.posts.length, 0);
  assert.match(d.el.innerHTML, /Blocked in this browser's settings/);

  // Already started, an iPhone outside the Home Screen, and a browser without push.
  t = load(); d = { ...day, start: new Date(Date.now() - 6e4), el: el() };
  await t.push.remind(d);
  assert.match(d.el.innerHTML, /It has already started/);
  t = load({ push: false, ios: true }); d = { ...day, el: el() };
  await t.push.remind(d);
  await new Promise(r => setTimeout(r, 10));
  assert.match(d.el.innerHTML, /On iPhone, add remmynd to your Home Screen first/);
  t = load({ push: false }); d = { ...day, el: el() };
  await t.push.remind(d);
  await new Promise(r => setTimeout(r, 10));
  assert.match(d.el.innerHTML, /Not available in this browser/);
});

test("follow through: the check alert, nudges, and stopping them", async () => {
  const vm = await import("node:vm");
  const src = readFileSync(join(root, "public/push.js"), "utf8");
  const start = new Date(Math.ceil((Date.now() + 2 * 864e5) / 6e4) * 6e4);
  const el = () => ({ isConnected: true, innerHTML: "", querySelector: () => ({ addEventListener() {} }) });
  const kinds = t => [...t.alerts.values()].sort((a, b) => a.at - b.at).map(a => a.kind + "@" + Math.round((a.at - start) / 6e4));

  // The check comes when it ends: start plus its length, or 30 minutes when the link has none.
  let t = loadPush(vm, src);
  await t.push.remind({ r: { t: "Demo day", d: 45 }, start, share: "https://remmynd.space/r/x", morningAt: null, el: el() });
  assert.deepEqual(kinds(t), ["before@-60", "start@0", "check@45"]);
  t = loadPush(vm, src);
  await t.push.remind({ r: { t: "Demo day" }, start, share: "https://remmynd.space/r/x", morningAt: null, el: el() });
  assert.deepEqual(kinds(t), ["before@-60", "start@0", "check@30"]);

  // Nudges: 10, 20 and 30 minutes after the start, numbered, only with the switch on.
  t = loadPush(vm, src);
  const d = { r: { t: "Demo day", d: 60 }, start, share: "https://remmynd.space/r/x", morningAt: null, el: el(), nudge: true };
  await t.push.remind(d);
  assert.deepEqual(kinds(t), ["before@-60", "start@0", "nudge@10", "nudge@20", "nudge@30", "check@60"]);
  assert.deepEqual([...t.alerts.values()].filter(a => a.kind === "nudge").map(a => a.n).sort(), [1, 2, 3]);
  assert.ok(t.posts.every(([, body]) => !body.pings || body.pings.length <= 8), "within 8 pings per request");
  // Opening the link stops the nudges; the check stays.
  assert.equal(await t.push.cancel([...t.alerts.values()][0].rkey, ["nudge"]), 3);
  assert.deepEqual(kinds(t), ["before@-60", "start@0", "check@60"]);
  assert.equal(t.posts.at(-1)[0], "/push/cancel");
  // The switch adds them back, once.
  assert.equal(await t.push.setNudge(d, true), 3);
  assert.equal(await t.push.setNudge(d, true), 0);
  assert.equal(await t.push.setNudge(d, false), 3);

  // Not yet: everything waiting goes, and one alert comes back at the chosen time.
  const at = start.getTime() + 864e5;
  assert.equal(await t.push.replan(d, at), true);
  assert.deepEqual([...t.alerts.values()].map(a => [a.kind, a.at]), [["replan", at]]);
  // Drop: nothing left.
  await t.push.cancel([...t.alerts.values()][0].rkey);
  assert.equal(t.alerts.size, 0);

  // Overnight (sleep-safe): one morning alert, no check or nudges in the night.
  t = loadPush(vm, src);
  await t.push.remind({ r: { t: "Launch", d: 60 }, start, share: "https://remmynd.space/r/y", morningAt: new Date(start.getTime() + 8 * 36e5), el: el(), nudge: true });
  assert.deepEqual(kinds(t), ["after@480"]);
});

test("follow through: check and nudge alerts on the device, Done and Not yet", async () => {
  const vm = await import("node:vm");
  const src = readFileSync(join(root, "public/sw.js"), "utf8");
  const now = Date.now();
  const stores = { alerts: new Map(), reminders: new Map() };
  const base = { rkey: "k1", title: "Demo day", start: now - 15 * 60e3, place: "https://lu.ma/demo", share: "https://remmynd.space/r/abc", shown: false };
  [{ ...base, id: "c1", kind: "check", at: now - 1000 }, { ...base, id: "n2", kind: "nudge", n: 2, at: now - 500 }, { ...base, id: "n3", kind: "nudge", n: 3, at: now + 10 * 60e3 },
    { ...base, rkey: "k2", title: "Call Mum", id: "r1", kind: "replan", at: now - 200 }].forEach(a => stores.alerts.set(a.id, a));
  stores.reminders.set("k1", { rkey: "k1", title: "Demo day", state: "held" });
  const keyOf = (store, v) => store === "alerts" ? v.id : v.rkey;
  const DB = { getAll: async st => [...stores[st].values()].map(v => ({ ...v })), put: async (st, v) => { stores[st].set(keyOf(st, v), { ...v }); }, del: async (st, k) => { stores[st].delete(k); } };
  const shown = [], opened = [], posts = [], listeners = {};
  const ctx = {
    URL, console, setTimeout, crypto, btoa, atob, location: { origin: "https://remmynd.space" }, caches: {},
    fetch: async (path, opts) => { posts.push([path, JSON.parse(opts.body)]); return { ok: true, json: async () => ({}) }; },
    Notification: { prototype: { actions: null }, maxActions: 2 }, importScripts: () => {},
    self: { addEventListener: (t, f) => { listeners[t] = f; }, navigator: {}, remmyndDB: DB,
      clients: { matchAll: async () => [], openWindow: async url => { opened.push(url); } },
      registration: { showNotification: async (title, opts) => { shown.push({ title, ...opts }); }, pushManager: { getSubscription: async () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/abc" }) } } }
  };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const wait = async fn => { let p; fn(x => { p = x; }); await p; };

  await wait(w => listeners.push({ waitUntil: w }));
  const by = t => shown.find(n => n.title === t);
  const check = by("Demo day: did you make it?"), nudge = by("Demo day has started"), back = by("Call Mum");
  assert.ok(check && nudge && back, "check, nudge and re-plan alerts are shown");
  assert.deepEqual(Array.from(check.actions, a => a.title), ["Done", "Not yet"]);
  assert.equal(check.data.url, "https://remmynd.space/r/abc", "a tap opens the ticket, which asks the same question");
  assert.equal(nudge.body, "Nudge 2 of 3. Tap to open.");
  assert.equal(nudge.data.url, "https://lu.ma/demo");
  assert.deepEqual(Array.from(back.actions, a => a.title), ["Done", "Not yet"]);
  assert.equal(by("Demo day: did you make it?") && shown.filter(n => /Nudge 3/.test(n.body)).length, 0, "nudge 3 waits for its time");

  // Tapping the nudge opens the link and stops the nudges still waiting.
  await wait(w => listeners.notificationclick({ action: "", notification: { close() {}, data: nudge.data }, waitUntil: w }));
  assert.deepEqual(opened, ["https://lu.ma/demo"]);
  assert.equal(stores.alerts.has("n3"), false, "nudge 3 is cancelled");
  assert.ok(stores.reminders.get("k1").openedAt, "opened is kept on the reminder");

  // Not yet opens the ticket with the re-plan sheet.
  await wait(w => listeners.notificationclick({ action: "notyet", notification: { close() {}, data: check.data }, waitUntil: w }));
  assert.equal(opened.at(-1), "https://remmynd.space/r/abc?act=replan");

  // Done marks it kept, without opening anything, and cancels what's left.
  stores.alerts.set("x1", { ...base, id: "x1", kind: "nudge", n: 3, at: now + 60e3 });
  await wait(w => listeners.notificationclick({ action: "done", notification: { close() {}, data: check.data }, waitUntil: w }));
  assert.equal(stores.reminders.get("k1").state, "kept");
  assert.ok(stores.reminders.get("k1").doneAt);
  assert.equal(stores.alerts.has("x1"), false);
  assert.deepEqual(posts.at(-1), ["/push/cancel", { endpoint: "https://fcm.googleapis.com/fcm/send/abc", ids: ["x1"] }]);
  assert.equal(opened.length, 2, "Done opens nothing");
});

test("lists: Coming up and My links, grouped Today, This week, Later, Kept", () => {
  const app = readFileSync(join(root, "public/app.js"), "utf8"), html = readFileSync(join(root, "public/index.html"), "utf8");
  const line = p => app.split("\n").find(l => l.startsWith(p));
  const groupOf = new Function(line("function parts(") + line("const dayNum=") + line("const groupOf=") + "; return groupOf;")();
  const relText = new Function(line("const relText=") + "; return relText;")();
  const tz = "Asia/Kolkata", at = (d, h, mi = 0) => R.zonedTime(2026, 11, d, h, mi, tz).getTime(), now = at(11, 10);
  // By the viewer's own calendar day: today until midnight, then the next seven days, then later.
  assert.deepEqual([at(11, 23, 59), at(12, 0, 5), at(18, 9), at(19, 9), at(10, 23)].map(t => groupOf(t, now, tz)), ["today", "week", "week", "later", "earlier"]);
  assert.deepEqual([relText(at(11, 10, 42), at(11, 11), now), relText(at(11, 13), at(11, 14), now), relText(at(11, 9, 30), at(11, 10, 30), now), relText(at(11, 8), at(11, 9), now)],
    ["in 42 min", "in 3 h", "now", "ended"]);
  assert.match(html, /<a href="\/#coming-up" id="tab-coming">Coming up<\/a><a href="\/#links" id="tab-links">My links<\/a>/);
  for (const w of ['"Swipe a row left, or tap ⋯, for "', '"Re-plan, Done and Delete."', '"Copy, Edit and Delete."', '"J and K move, "', '"Delete removes, Enter opens."',
    '[["replan","Re-plan"],["done","Done"],["delete","Delete"]]', '[["copy","Copy"],["edit","Edit"],["delete","Delete"]]',
    "Nothing coming up yet. Write one in the bar below, then tap Remind me.", "No reminders made yet. Write one in the bar below and press Enter.", 'GROUPS={today:"Today",week:"This week",later:"Later",kept:"Kept"']) assert.ok(app.includes(w), "app.js has " + w);
  assert.match(app, /if\(k==="j"\|\|k==="k"\)/, "J and K move");
  assert.match(app, /rowAct\(li\.dataset\.rkey,k==="d"\?"done":"replan",i\)/, "D marks done, S re-plans");
  assert.doesNotMatch(readFileSync(join(root, "public/push.js"), "utf8"), /renderHome|coming-up/, "the old home card is gone");
});

test("extras: Kept N of M this month, Ctrl or Cmd + K, and the floating countdown", async () => {
  const app = readFileSync(join(root, "public/app.js"), "utf8"), html = readFileSync(join(root, "public/index.html"), "utf8");
  const line = p => app.split("\n").find(l => l.startsWith(p));

  // Kept N of M this month: what came due this month (once it's over, or when it was marked done); kept is what was marked Done.
  const keptCount = new Function(line("function parts(") + line("function offsetMin(") + line("function zonedToUTC(") + line("const keptCount=") + "; return keptCount;")();
  const tz = "Asia/Kolkata", at = (mo, d, h, mi = 0) => R.zonedTime(2026, mo, d, h, mi, tz).getTime(), now = at(11, 20, 12);
  const recs = [
    { start: at(11, 3, 9), state: "kept", doneAt: at(11, 3, 10) }, // kept this month
    { start: at(10, 31, 9), state: "kept", doneAt: at(11, 1, 8) }, // marked done on the 1st: this month
    { start: at(10, 30, 9), state: "kept", doneAt: at(10, 30, 10) }, // last month
    { start: at(11, 10, 9), state: "held" }, // over, never marked done
    { start: at(11, 10, 9), state: "dropped" }, // dropped: not kept
    { start: at(11, 2, 9), replanAt: at(11, 2, 10), state: "held" }, // re-planned, and that time has passed too
    { start: at(11, 20, 11, 30), state: "held" }, // still going (an hour long): not yet
    { start: at(11, 19, 9), replanAt: at(11, 21, 9), state: "held" }, // re-planned to tomorrow: not yet
    { start: at(11, 25, 9), state: "held" }, // later this month: not yet
  ];
  assert.deepEqual(keptCount(recs, now, tz), { k: 2, n: 5 });
  assert.deepEqual(keptCount([], now, tz), { k: 0, n: 0 });
  assert.match(html, /<button type="button" class="kept" id="kept" aria-label="Share your year" hidden><svg class="s-on"[^>]*aria-hidden="true">[\s\S]*?<\/svg><span id="kept-n"><\/span><\/button>/, "the kept line is a button: it opens Share your year");
  assert.ok(app.includes('$("#kept-n").textContent="Kept "+kc.k+" of "+kc.n+" this month";$("#kept").hidden=!(up&&kc.k);'), "shown on Coming up once one is kept, never as a zero");

  // Ctrl or Cmd + K, and Search and commands in the menu, open the palette; it loads only then.
  assert.match(app, /if\(\(e\.metaKey\|\|e\.ctrlKey\)&&!e\.altKey&&!e\.shiftKey&&\(e\.key\|\|""\)\.toLowerCase\(\)==="k"\)\{e\.preventDefault\(\);openPalette\(\);\}/);
  assert.ok(app.includes('import("/palette.js")') && app.includes('$("#cmd-btn").addEventListener("click",openPalette)'));
  assert.ok(html.includes('<button type="button" class="btn" id="cmd-btn">Search and commands<kbd id="cmd-k">Ctrl K</kbd></button>'));
  const P = await import("../public/palette.js");
  const called = [];
  const api = {
    host: "remmynd.space", theme: "dark", sound: true, accountLabel: "Sign in to sync and get email", install: null, when: t => (t > now ? "soon" : "before"),
    recs: [
      ...[1, 2, 3, 4, 5, 6].map(i => ({ title: "Call " + i, start: now + i * 36e5, share: "https://remmynd.space/r/c" + i, state: "held" })),
      { title: "Dentist", start: now - 864e5, doneAt: now - 8e7, state: "kept", share: "https://remmynd.space/r/d" },
      { title: "Gone", start: now + 36e5, state: "dropped", share: "https://remmynd.space/r/g" },
    ],
    links: [{ title: "Call 1", start: now + 36e5, share: "https://remmynd.space/r/c1" }, { title: "Book club", start: now + 2 * 864e5, share: "https://remmynd.space/#bc", private: true }],
    pages: [["Why", "https://remmynd.space/why"], ["GitHub", "https://github.com/Remmynd/remmynd"], ["Privacy", "/privacy"]],
    go: u => called.push(["go", u]), newOne: t => called.push(["new", t]), setTheme: t => called.push(["theme", t]), setSound: on => called.push(["sound", on]), account: () => called.push(["account"]),
  };
  const items = P.commands(api, now), labels = list => list.map(i => i.group + ": " + i.label);
  const first = P.pick(items, "", api.newOne);
  assert.deepEqual(labels(first).slice(0, 8), ["Do: New reminder", "Go to: Coming up", "Go to: My links", "Reminders: Call 1", "Reminders: Call 2", "Reminders: Call 3", "Reminders: Call 4", "Reminders: Call 5"], "what's next first, five before you type");
  assert.ok(!labels(first).includes("Reminders: Gone") && !labels(first).includes("Reminders: Call 6"));
  assert.deepEqual(labels(P.pick(items, "call 6", api.newOne)), ["Reminders: Call 6", "Make: New reminder: call 6"], "typing finds the rest");
  assert.deepEqual(labels(P.pick(items, "book", api.newOne)), ["Links: Book club", "Make: New reminder: book"], "a link that is also a reminder is listed once");
  assert.equal(P.pick(items, "book", api.newOne)[0].hint, "soon · private");
  assert.deepEqual(labels(P.pick(items, "dark", api.newOne)), ["Settings: Theme: Dark", "Make: New reminder: dark"]);
  assert.equal(items.find(i => i.label === "Theme: Dark").hint, "On");
  assert.ok(!items.some(i => /float/i.test(i.label)), "no float command unless the ticket can float");
  assert.ok(P.commands({ ...api, float: () => {} }, now).some(i => i.label === "Float the countdown above my windows"));
  assert.deepEqual(labels(P.pick(items, "github", api.newOne)), ["Pages: GitHub", "Make: New reminder: github"]);
  const make = P.pick(items, "Dentist tue 4pm", api.newOne);
  assert.deepEqual(labels(make), ["Make: New reminder: Dentist tue 4pm"], "nothing matches: it offers to make it");
  make[0].run();
  P.pick(items, "call 2", api.newOne)[0].run();
  items.find(i => i.label === "Turn the sound off").run();
  items.find(i => i.label === "Theme: Light").run();
  assert.deepEqual(called, [["new", "Dentist tue 4pm"], ["go", "https://remmynd.space/r/c2"], ["sound", false], ["theme", "light"]]);
  const pal = readFileSync(join(root, "public/palette.js"), "utf8");
  assert.match(pal, /role="combobox" aria-expanded="true" aria-controls="pal-list"/);
  assert.match(pal, /role="listbox"/);
  assert.match(pal, /setAttribute\("aria-activedescendant"/);

  // The floating countdown: offered only where Document Picture-in-Picture exists, loaded only when asked for.
  assert.ok(app.includes('const PIP="documentPictureInPicture" in window') && app.includes('const floatRow=()=>{if(!PIP||FL.no)return"";') && app.includes('import("/float.js")'));
  assert.ok(app.includes("Float it above my windows"));
  const F = await import("../public/float.js");
  assert.deepEqual([F.left(41 * 6e4 + 58e3), F.left(5 * 36e5 + 41 * 6e4 + 58e3), F.left(3 * 864e5 + 5), F.left(-1)], ["41:58", "5:41:58", "3 days", "00:00"]);
  const ev = { title: "Demo day", at: now, end: now + 36e5 };
  assert.deepEqual([F.face(ev, now - 2 * 36e5), F.face(ev, now - 6e4), F.face(ev, now + 1), F.face(ev, now + 36e5)].map(f => [f.state, f.big, f.small]),
    [["held", "2:00:00", "until Demo day"], ["soon", "01:00", "until Demo day"], ["now", "Now", "Demo day"], ["missed", "Ended", "Demo day"]]);
  const fl = readFileSync(join(root, "public/float.js"), "utf8");
  assert.match(fl, /for \(const href of \["\/app\.css", "\/float\.css"\]\)/, "the window uses the site's own stylesheets");
  assert.match(fl, /win\.setInterval\(paint, 1000\)/, "the floating window keeps its own time, so a background tab doesn't slow it");

  // None of it is in the first visit, and the new stylesheets use tokens only.
  assert.ok(!firstVisit({ cache: true }).some(f => /^(palette|float)\./.test(f)));
  for (const f of ["palette.css", "float.css"]) assert.doesNotMatch(readFileSync(join(root, "public", f), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""), /#[0-9a-f]{3,8}\b|rgba?\(/i, f + " uses token names, not raw colours");
});

test("share target: text shared from another app lands in the bar", async () => {
  // Installed on Android, remmynd is in the share sheet; what's shared opens /share?title=&text=&url=.
  const man = JSON.parse(readFileSync(join(root, "public/manifest.webmanifest"), "utf8"));
  assert.deepEqual(man.share_target, { action: "/share", method: "GET", enctype: "application/x-www-form-urlencoded", params: { title: "title", text: "text", url: "url" } });

  // The Worker answers with the app itself, never stored, and refuses anything but GET and HEAD.
  const worker = (await import("../worker/index.js")).default;
  const env = shellEnv();
  let res = await worker.fetch(new Request("https://remmynd.space/share?text=Dentist+Tue+4pm"), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.match(await res.text(), /<html/);
  assert.equal((await worker.fetch(new Request("https://remmynd.space/share", { method: "POST" }), env)).status, 405);

  // The page makes one line of title, text and link (each once), and reads it like anything typed in the bar.
  const app = readFileSync(join(root, "public/app.js"), "utf8");
  const line = p => app.split("\n").find(l => l.startsWith(p));
  const shareLine = new Function(line("const shareLine=") + "; return shareLine;")();
  const q = o => new URLSearchParams(o);
  assert.equal(shareLine(q({ title: "Concert tickets", url: "https://tix.example/e/42" })), "Concert tickets https://tix.example/e/42");
  assert.equal(shareLine(q({ text: "Standup tomorrow 9:30 https://meet.example/abc", url: "https://meet.example/abc" })), "Standup tomorrow 9:30 https://meet.example/abc", "a link already in the text isn't added twice");
  assert.equal(shareLine(q({ title: "Dentist Tue 4pm", text: "Dentist Tue 4pm" })), "Dentist Tue 4pm");
  assert.equal(shareLine(q({ text: "Book club\n  Thursday   7pm" })), "Book club Thursday 7pm", "the bar is one line");
  assert.equal(shareLine(q({ text: "x".repeat(900) })).length, 600, "no longer than the bar takes");
  assert.equal(shareLine(q({})), "");
  assert.match(app, /if\(p==="\/share"\|\|p==="\/share\/"\)return fromShare\(\);/);
  assert.match(app, /history\.replaceState\(null,"","\/"\)/, "the address goes back to / so a reload doesn't share it again");
  const p = R.parse(shareLine(q({ title: "Dentist appointment Tue 4pm", url: "https://smile.example/visit" })), { timeZone: "Asia/Kolkata", now: new Date("2026-11-11T10:00:00Z") });
  assert.deepEqual([p.title, p.start.toISOString(), p.place], ["Dentist appointment", "2026-11-17T10:30:00.000Z", "https://smile.example/visit"]);
});

test("my plan: say when and where, and the alerts and emails repeat it back", async () => {
  const app = readFileSync(join(root, "public/app.js"), "utf8"), sw = readFileSync(join(root, "public/sw.js"), "utf8");
  // On a held reminder, a short line kept with the reminder (synced when signed in), never in the link.
  assert.ok(app.includes('<label class="plan" for="s-plan"><span class="opt-text"><b>My plan</b><span>Say when and where. Your alerts repeat it back.</span></span><input id="s-plan" type="text" maxlength="120"'));
  assert.ok(app.includes('value="\'+esc(rec.plan||"")+\'"'), "the saved plan is escaped back into the field");
  assert.match(app, /const v=x\.value\.replace\(\/\\s\+\/g," "\)\.trim\(\)\.slice\(0,120\);if\(v===\(S\.rec\.plan\|\|""\)\)return;S\.rec\.plan=v;keepRec\(\);/);
  assert.ok(app.includes("Plan saved. Your alerts will repeat it."));
  const pick = name => app.split("\n").find(l => l.startsWith("const " + name + "="));
  assert.doesNotMatch(pick("linkFor") + pick("enc"), /plan/, "the plan never goes in a link");
  // When it's time, the ticket shows it.
  assert.match(app, /plan\?'<p class="plan-say"><span class="label">Your plan<\/span>'\+esc\(plan\)\+'<\/p>':''/);

  // Phone alerts: the service worker reads the plan from this device when it shows an alert.
  const block = sw.slice(sw.indexOf("const short ="), sw.indexOf("const PLATFORM_HAS_ACTIONS"));
  const view = new Function(block + "; return view;")();
  const start = Date.UTC(2026, 11, 4, 11, 30), a = { title: "Demo day", start, place: "https://zoom.us/j/123" };
  assert.match(view({ ...a, kind: "before", at: start - 36e5 }, "At my desk, 5 minutes early").body, /zoom\.us\/j\/123\nYour plan: At my desk, 5 minutes early$/);
  assert.equal(view({ ...a, kind: "start", at: start }, "At my desk").body, "Tap to open zoom.us/j/123\nYour plan: At my desk");
  assert.equal(view({ ...a, kind: "nudge", at: start + 6e5, n: 2 }, "At my desk").body, "Nudge 2 of 3. Tap to open.\nYour plan: At my desk");
  assert.equal(view({ ...a, kind: "check", at: start + 36e5 }, "At my desk").body, "Tap Done, or Not yet to pick another time.", "the check asks its question only");
  assert.equal(view({ ...a, kind: "start", at: start }, "").body, "Tap to open zoom.us/j/123", "no plan, no line");
  assert.match(sw, /const plans = new Map\(\(await DB\.getAll\("reminders"\)\.catch\(\(\) => \[\]\)\)\.map\(r => \[r\.rkey, typeof r\.plan === "string" \? r\.plan\.slice\(0, 120\) : ""\]\)\);/);
  assert.match(sw, /const v = view\(a, plans\.get\(a\.rkey\)\);/);

  // Reminder emails, when signed in.
  const { reminderMail } = await import("../worker/account.js");
  const d = { title: "Demo day", start, tz: "Asia/Kolkata", place: "Studio 4", share: "https://remmynd.space/r/abc", plan: "  At my desk,\n 5 minutes <early>  " };
  const m = reminderMail(d, "before", "https://remmynd.space/api/mail/stop?u=1&t=x", "https://remmynd.space");
  assert.match(m.text, /^In 1 hour: Demo day\nFri 4 Dec, 5:00 PM IST\nStudio 4\nYour plan: At my desk, 5 minutes <early>\n/);
  assert.ok(m.html.includes("Your plan</span>At my desk, 5 minutes &lt;early&gt;</p>"), "escaped in the HTML email");
  const none = reminderMail({ ...d, plan: undefined }, "start", "https://remmynd.space/api/mail/stop?u=1&t=x", "https://remmynd.space");
  assert.doesNotMatch(none.text + none.html, /Your plan/);
  assert.equal(reminderMail({ ...d, plan: "x".repeat(500) }, "start", "s", "https://remmynd.space").text.match(/Your plan: (x+)/)[1].length, 120);
});

test("smart paste: the browser's on-device AI reads an email or a poster into one line", async () => {
  const app = readFileSync(join(root, "public/app.js"), "utf8"), sp = readFileSync(join(root, "public/smartpaste.js"), "utf8");
  // Offered only on a long paste or an image, only where the browser has the Prompt API, and loaded only then.
  assert.ok(app.includes('C.input.addEventListener("paste",e=>{const d=e.clipboardData;if(!d||!("LanguageModel" in self))return;'));
  assert.ok(app.includes('if(image||t.length>80||/\\n/.test(t.trim()))import("/smartpaste.js").then(m=>m.offer({text:t,image,form:C.form,put:newOne,toast,R,timeZone:TZ}))'));
  assert.ok(!firstVisit({ cache: true }).some(f => /^smartpaste\./.test(f)), "the first visit doesn't download it");
  assert.doesNotMatch(readFileSync(join(root, "public/smartpaste.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""), /#[0-9a-f]{3,8}\b|rgba?\(/i, "smartpaste.css uses token names");

  // It runs on the device: it never asks a server for anything, and says so before it starts.
  assert.doesNotMatch(sp, /fetch\(|XMLHttpRequest|sendBeacon|WebSocket/);
  assert.ok(sp.includes("Runs on this device. Nothing is sent anywhere."));
  assert.ok(sp.includes('if (ready === "unavailable")'), "no offer where the model can't run");
  assert.match(sp, /initialPrompts: \[\{ role: "system", content: instructions\(new Date\(\), timeZone\) \}\]/);
  assert.match(sp, /m\.addEventListener\("downloadprogress"/, "a first download shows its progress");
  assert.match(sp, /session\.prompt\(\[\{ role: "user", content \}\], \{ responseConstraint: SCHEMA \}\)/);
  assert.match(sp, /finally \{ if \(session\) session\.destroy\(\); \}/);
  assert.match(sp, /\{ type: "image", value: image \}/, "an image goes to the model with the text");

  const S = await import("../public/smartpaste.js");
  assert.deepEqual(S.SCHEMA.required, ["title", "date", "time", "time_zone", "duration_minutes", "place"]);
  assert.equal(S.SCHEMA.additionalProperties, false);
  const said = S.instructions(new Date("2026-11-11T10:00:00Z"), "Asia/Kolkata");
  assert.ok(said.includes("Today is Wednesday, 11 November 2026 and the reader's time zone is Asia/Kolkata."));
  assert.ok(said.includes("Never invent a date or time."));

  // The answer becomes one line the bar reads like anything typed, in the reader's zone.
  const tz = "Asia/Kolkata", now = new Date("2026-11-11T10:00:00Z");
  const line = r => S.lineFrom(r, tz, R.zonedTime);
  const read = l => { const p = R.parse(l, { timeZone: tz, now }); return [p.title, p.start && p.start.toISOString(), p.dur, p.place]; };
  let out = line({ title: "Quarterly review", date: "2026-12-05", time: "18:00", time_zone: "", duration_minutes: 90, place: "Studio 4, Main Street" });
  assert.deepEqual(out, { line: "Quarterly review 2026-12-05 18:00 for 90 min at Studio 4, Main Street", found: true });
  assert.deepEqual(read(out.line), ["Quarterly review", "2026-12-05T12:30:00.000Z", 90, "Studio 4, Main Street"]);
  out = line({ title: "Webinar", date: "2026-12-05", time: "09:00", time_zone: "America/New_York", duration_minutes: 0, place: "https://zoom.us/j/1" });
  assert.equal(out.line, "Webinar 2026-12-05 19:30 https://zoom.us/j/1", "a time written in another zone is moved into the reader's");
  assert.deepEqual(read(out.line), ["Webinar", "2026-12-05T14:00:00.000Z", null, "https://zoom.us/j/1"]);
  assert.equal(line({ title: "Standup", date: "2026-12-07", time: "09:30", time_zone: "Asia/Kolkata", duration_minutes: 15, place: "meet.example/abc" }).line, "Standup 2026-12-07 09:30 for 15 min meet.example/abc");
  assert.equal(line({ title: "Dentist", date: "2026-11-17", time: "", time_zone: "", duration_minutes: 0, place: "Smile Clinic" }).line, "Dentist 2026-11-17 at Smile Clinic", "a date alone: the bar reads it as 9 AM");
  assert.deepEqual(line({ title: "Book club", date: "", time: "19:00", time_zone: "", duration_minutes: 0, place: "" }), { line: "Book club", found: false });
  for (const date of ["2026-13-40", "2026-11-31", "12/05/2026", "soon"]) assert.equal(line({ title: "X", date, time: "10:00" }).found, false, date);
  assert.equal(line({ title: "Leap", date: "2028-02-29" }).found, true);
  assert.equal(line({ title: "X", date: "2026-12-05", time: "25:99" }).line, "X 2026-12-05", "a time that isn't one is left out");
  assert.equal(line({ title: "X", date: "2026-12-05", duration_minutes: 5000 }).line, "X 2026-12-05", "and so is a length out of range");
  assert.equal(line({ title: "  Two\n  lines  ", date: "", place: "" }).line, "Two lines");
  assert.equal(line({ title: "t".repeat(500) }).line.length, 120);
  // In the bar, written the way a person types it, and read back the same by the parser.
  const later = new Date("2026-11-16T17:00:00Z"), ny = "America/New_York";
  const say = (r, o = {}) => S.lineFrom(r, ny, R.zonedTime, { natural: true, now: later, ...o }).line;
  assert.equal(say({ title: "Rooftop Jazz Night", date: "2026-12-04", time: "19:30", place: "The Wythe Hotel" }), "Rooftop Jazz Night Dec 4 7:30pm at The Wythe Hotel");
  assert.equal(say({ title: "Brunch", date: "2027-01-03", time: "11:00" }), "Brunch Jan 3 11am", "next January needs no year");
  assert.equal(say({ title: "Reunion", date: "2027-12-20" }), "Reunion Dec 20, 2027", "a year away says which year");
  assert.equal(say({ title: "Run", date: "2026-12-05", time: "06:00" }, { hour12: false }), "Run Dec 5 06:00", "24-hour devices stay 24-hour");
  for (const [l, want] of [["Rooftop Jazz Night Dec 4 7:30pm at The Wythe Hotel", "2026-12-05T00:30:00.000Z"], ["Brunch Jan 3 11am", "2027-01-03T16:00:00.000Z"], ["Reunion Dec 20, 2027", "2027-12-20T14:00:00.000Z"], ["Run Dec 5 06:00", "2026-12-05T11:00:00.000Z"]])
    assert.equal(R.parse(l, { now: later, timeZone: ny }).start.toISOString(), want, l);
  assert.equal(S.twelveHour("en-US"), true);
  assert.equal(S.twelveHour("en-GB"), false);
  assert.deepEqual(line(null), { line: "", found: false });
});

test("talk: tap the mic, say it, and a line with a time becomes the link (ADDENDUM-1, slice 2)", async () => {
  const app = readFileSync(join(root, "public/app.js"), "utf8"), html = readFileSync(join(root, "public/index.html"), "utf8");
  const src = readFileSync(join(root, "public/talk.js"), "utf8"), css = readFileSync(join(root, "public/talk.css"), "utf8");
  const worker = (await import("../worker/index.js")).default, env = shellEnv();

  // The mic for this site only. The reminder card and the live badge never grant it.
  assert.ok(readFileSync(join(root, "public/_headers"), "utf8").includes("Permissions-Policy: camera=(), microphone=(self), geolocation=(), interest-cohort=()"));
  const code = R.createLink({ title: "Demo day", start: new Date("2026-12-05T12:30:00Z") }).split("/r/")[1];
  for (const path of ["/embed/" + code, "/b/" + code + ".svg"]) {
    const res = await worker.fetch(new Request("https://remmynd.space" + path), env);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=()", path);
  }

  // Loaded on the first tap only. It never makes a request, and it never measures the sound.
  assert.ok(!firstVisit({ cache: true }).some(f => /^talk\./.test(f)), "the first visit doesn't download it");
  assert.doesNotMatch(src, /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|getUserMedia|AudioContext/);
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ""), /#[0-9a-f]{3,8}\b|rgba?\(/i, "talk.css uses token names");
  assert.ok(css.includes("@media (prefers-reduced-motion:reduce){.talk-dot{animation:none}}"), "the dot stops under reduced motion");

  // The mic shows only where the browser can listen.
  const line = p => app.split("\n").find(l => l.startsWith(p));
  const canTalk = new Function(line("const canTalk=") + "; return canTalk;")();
  const API = function () {};
  assert.equal(canTalk({ isSecureContext: true, navigator: {} }), false, "no speech recognition, as in Firefox");
  assert.equal(canTalk({ webkitSpeechRecognition: API, isSecureContext: true, navigator: { standalone: true } }), false, "the iPhone Home Screen app");
  assert.equal(canTalk({ webkitSpeechRecognition: API, isSecureContext: true, navigator: { standalone: false } }), true, "Safari");
  assert.equal(canTalk({ SpeechRecognition: API, webkitSpeechRecognition: API, isSecureContext: true, navigator: {} }), true, "Chrome");
  assert.equal(canTalk({ SpeechRecognition: API, isSecureContext: false, navigator: {} }), false, "not off https");
  assert.ok(html.includes('<button type="button" class="cap-talk" id="talk" aria-label="Talk" aria-pressed="false" hidden>'), "hidden until the check passes");
  assert.ok(app.includes('if(NATIVE_TALK||canTalk(window))T.btn.hidden=false;else if(MOBILE){T.hint.textContent="Type it, or use your keyboard\'s mic.";T.hint.classList.add("idle");T.hint.hidden=false;}'), "the app's own Talk aside, the web rule is unchanged");
  assert.ok(app.includes('import("/talk.js").then(m=>m.toggle({input:C.input,form:C.form,btn:T.btn,hint:T.hint,make,timed,parse:R.parse,at:d=>fShort(d,TZ),timeZone:TZ}))'), "loaded on the tap");

  // Made by itself only with a clock time or "in 20 minutes". A day alone, or a part of the day, waits in the bar.
  const timed = new Function(line("const timed=") + "; return timed;")();
  const now = new Date("2026-11-11T14:10:00Z"), timeZone = "Asia/Kolkata", p = l => R.parse(l, { now, timeZone });
  for (const l of ["Demo day Friday five pm", "doctor appointment at quarter past 4 tomorrow", "webinar next Friday at 5 o'clock", "call mom tonight at 9",
    "lunch at noon tomorrow", "meeting in 20 minutes", "meeting in half an hour", "Standup 9:30", "yoga at half past six tomorrow morning"]) assert.equal(timed(p(l)), true, l);
  for (const l of ["pay rent on 1st December", "Dentist tomorrow", "call mom tonight", "Dinner Friday night", "yoga tomorrow morning", "call the bank"]) assert.equal(timed(p(l)), false, l);

  // talk.js itself, with a stand-in for the browser's speech recognition and the few page parts it touches.
  class Rec {
    constructor() { Rec.all.push(this); }
    start() { this.onstart(); }
    stop() { this.stopped = true; }
    abort() { this.aborted = true; this.onerror({ error: "aborted" }); this.onend(); }
  }
  Rec.prototype.processLocally = false;
  Rec.all = []; Rec.answer = "available";
  Rec.available = async q => { Rec.asked = q; return Rec.answer; };
  const on = {}, byId = {}, store = {};
  const node = () => ({ kids: [], attrs: {}, hidden: true, textContent: "", value: "", events: {},
    classList: { set: new Set(), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); }, contains(c) { return this.set.has(c); } },
    setAttribute(k, v) { this.attrs[k] = v; }, prepend(x) { this.kids.unshift(x); }, after(x) { this.next = x; byId[x.id] = x; }, remove() { delete byId[this.id]; },
    addEventListener(t, f) { (this.events[t] ||= []).push(f); }, dispatchEvent(e) { (this.events[e.type] || []).forEach(f => f(e)); return true; } });
  const saved = { window: globalThis.window, document: globalThis.document, localStorage: globalThis.localStorage };
  globalThis.window = { webkitSpeechRecognition: Rec };
  globalThis.document = { head: { append() {} }, querySelector: () => null, createElement: () => node(), getElementById: id => byId[id] || null, addEventListener(t, f) { (on[t] ||= []).push(f); } };
  globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } };
  if (!globalThis.navigator) globalThis.navigator = { language: "en-IN" };
  try {
    const T = await import("../public/talk.js");
    const input = node(), form = node(), btn = node(), hint = node(), made = [], typed = [];
    input.addEventListener("input", () => typed.push(input.value));
    const at = d => new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(d);
    const o = { input, form, btn, hint, make: l => made.push(l), timed, parse: R.parse, at, timeZone };
    const hear = (r, t) => r.onresult({ results: [[{ transcript: t }]] });
    const say = async () => { await T.toggle(o); return Rec.all.at(-1); };

    // First use: on the device where it can be, listening shown, the note once, each result in the bar, then made.
    let r = await say();
    assert.deepEqual([r.lang, r.interimResults, r.continuous, r.maxAlternatives, r.processLocally], [navigator.language, true, false, 1, true]);
    assert.deepEqual(Rec.asked, { langs: [navigator.language], processLocally: true });
    assert.ok(form.classList.contains("listening"));
    assert.equal(btn.attrs["aria-pressed"], "true");
    assert.deepEqual([hint.textContent, hint.hidden, hint.kids[0].className], ["Listening. Pause to finish.", false, "talk-dot"]);
    assert.ok(byId["talk-note"].textContent.startsWith("If you use the mic, your browser turns your speech into text"), "the note, on first use");
    assert.equal(store["rm:talk-note"], "1");
    hear(r, "Demo day"); hear(r, "Demo day Friday five pm");
    assert.deepEqual(typed, ["Demo day", "Demo day Friday five pm"], "each result goes into the bar as if typed");
    r.onend();
    assert.deepEqual(made, ["Demo day Friday five pm"], "made, with the line it heard");
    assert.ok(!form.classList.contains("listening"));
    assert.equal(btn.attrs["aria-pressed"], "false");
    assert.equal(hint.hidden, true);

    // A day alone waits for a time; what's said next is added after it. No language download is started.
    input.value = ""; Rec.answer = "downloadable";
    r = await say();
    assert.equal(r.processLocally, false, "the browser's usual way");
    assert.equal(byId["talk-note"], undefined, "the note shows on first use only");
    hear(r, "Dentist tomorrow"); r.onend();
    assert.equal(made.length, 1, "a day alone isn't made");
    assert.equal(input.value, "Dentist tomorrow");
    assert.equal(hint.textContent, "Say a time, or press Enter for 9:00 AM.");
    r = await say();
    hear(r, "at 4 pm");
    assert.equal(input.value, "Dentist tomorrow at 4 pm");
    r.onend();
    assert.equal(made.at(-1), "Dentist tomorrow at 4 pm");

    // Nothing about when: ask. Typing clears it.
    input.value = "";
    r = await say(); hear(r, "call the bank"); r.onend();
    assert.deepEqual([hint.textContent, hint.hidden], ["Say when, like “Friday 5 pm”.", false]);
    input.value = "call the bank Friday"; input.dispatchEvent(new Event("input"));
    assert.equal(hint.hidden, true);

    // A second tap finishes early. Esc or Cancel stops without making anything.
    input.value = "";
    r = await say(); await T.toggle(o);
    assert.equal(r.stopped, true, "a second tap finishes early");
    r.onend();
    const count = made.length;
    r = await say(); hear(r, "Demo day Friday 5 pm");
    on.keydown.forEach(f => f({ key: "Escape" }));
    assert.equal(r.aborted, true, "Esc");
    r = await say(); hear(r, "Demo day Friday 5 pm");
    on.click.forEach(f => f({ target: { closest: s => s === '[data-act="cancel"]' ? {} : null } }));
    assert.equal(r.aborted, true, "Cancel");
    assert.equal(made.length, count, "nothing made");

    // Errors say what to do, or stop quietly.
    for (const [error, said] of [["not-allowed", "The mic is blocked for this site. You can still type."], ["service-not-allowed", "The mic is blocked for this site. You can still type."],
      ["network", "Speech needs a connection in this browser. You can still type."], ["no-speech", ""], ["audio-capture", ""]]) {
      input.value = "";
      r = await say(); r.onerror({ error }); r.onend();
      assert.deepEqual([hint.textContent, hint.hidden], [said, !said], error);
    }
    // A language the device can't do: once more, the browser's usual way.
    Rec.answer = "available";
    r = await say();
    assert.equal(r.processLocally, true);
    const n = Rec.all.length;
    r.onerror({ error: "language-not-supported" }); r.onend();
    assert.equal(Rec.all.length, n + 1);
    const again = Rec.all.at(-1);
    assert.equal(again.processLocally, false, "tried once more without it");
    again.onerror({ error: "language-not-supported" }); again.onend();
    assert.equal(Rec.all.length, n + 1, "only once");
    assert.equal(made.length, count);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; }
  }

  // On the ready screen: what it heard, as text, and Fix, which is the Edit button.
  assert.ok(html.includes('<p class="heard" id="heard" hidden><span>Heard: “<span id="heard-t"></span>”</span><button type="button" class="linkish" id="f-fix">Fix</button></p>'));
  assert.ok(app.includes('$("#heard").hidden=!m.heard;$("#heard-t").textContent=m.heard||"";'));
  assert.ok(app.includes('$("#f-fix").addEventListener("click",()=>F.edit.click());'));
  // Made without a tap on Copy (Talk, /new?q=): the link is copied where the browser allows it, and "Copied" shows only when it was.
  assert.ok(app.includes('function copy(text,msg,done,quiet){const ok=()=>{toast(msg||"Copied");if(done)done();};const fb=()=>{if(quiet)return;'));
  assert.ok(app.includes('copy(link,"Link copied. Share it anywhere.",copied,!!(heard||auto));'));
  assert.equal(app.split("F.copied.hidden=false").length, 2, "only copied() shows it");
  assert.ok(app.includes('if(typing&&D.mode!=="draft"){D.mode="draft";swap(()=>{if(D.mode==="draft"){setMode("draft");renderDraft();}});}'), "a link made while the bar switches to the preview stays on the ready screen");

  // /new?q=<line>: the line in the bar, and made when it has a time, as Talk does.
  const res = await worker.fetch(new Request("https://remmynd.space/new?q=Dentist+tomorrow+4pm"), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.match(await res.text(), /<title>remmynd<\/title>/);
  assert.ok(app.includes('line=(q.get("q")||"").replace(/\\s+/g," ").trim().slice(0,600);'));
  assert.ok(app.includes('if(line){intoBar(line);const p=R.parse(line,{timeZone:TZ});if(timed(p))make(null,true);return;}'));
  assert.ok(readFileSync(join(root, "public/docs/index.html"), "utf8").includes("https://remmynd.space/new?q=Dentist+tomorrow+4pm"), "on the docs page");
  assert.ok(readFileSync(join(root, "public/llms.txt"), "utf8").includes("https://remmynd.space/new?q=Dentist+tomorrow+4pm"), "and in llms.txt");

  // The Talk shortcut on the app's icon focuses the bar and marks the mic. It doesn't listen by itself.
  const man = JSON.parse(readFileSync(join(root, "public/manifest.webmanifest"), "utf8"));
  assert.deepEqual(man.shortcuts.map(s => [s.name, s.url]), [["New reminder", "/"], ["Talk", "/?talk=1"]]);
  assert.ok(app.includes('if(new URLSearchParams(location.search).get("talk")==="1"){history.replaceState(null,"","/"+location.hash);if(!T.btn.hidden)T.btn.classList.add("mark");setTimeout(()=>C.input.focus());}'));
});

test("story card: a picture for Stories, drawn on the device, with the link copied (ADDENDUM-1, slice 3)", async () => {
  const app = readFileSync(join(root, "public/app.js"), "utf8"), html = readFileSync(join(root, "public/index.html"), "utf8");
  const src = readFileSync(join(root, "public/story.js"), "utf8"), css = readFileSync(join(root, "public/story.css"), "utf8");

  // A Story button in Share it. The link is copied inside the tap, where every browser allows it; the card loads after.
  assert.ok(html.includes('<button class="btn" id="f-story" type="button">'));
  assert.ok(app.includes('$("#f-story").addEventListener("click",e=>{const m=D.made,b=e.currentTarget;if(!m)return;const cb=navigator.clipboard,copied=cb&&cb.writeText?cb.writeText(m.link).then(()=>true,()=>false):Promise.resolve(false);'));
  assert.ok(app.includes('import("/story.js").then(x=>x.open({ev:m.ev,link:m.link,timeZone:TZ,copied,copy,toast,from:b}))'));
  assert.ok(!firstVisit({ cache: true }).some(f => /^story\./.test(f)), "the first visit doesn't download it");
  assert.doesNotMatch(src, /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|<script/, "nothing is uploaded, and no script from another host");
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ""), /#[0-9a-f]{3,8}\b|rgba?\(/i, "story.css uses token names");

  const S = await import("../public/story.js");
  const ring = await import("../public/ring.js");
  assert.deepEqual(ring.GEOMETRY, { RING: 44, HAND: 30, NIGHT: 33, GAP: 18, DOT: 8 }, "the card's ring is ring.js's own");

  // The card's words: a date and time, never time left. A picture can't tick.
  const tz = "Asia/Kolkata", now = Date.now();
  for (const ms of [5 * 60e3, 3 * 3600e3, 20 * 3600e3, 26 * 3600e3, 3 * 864e5, 40 * 864e5, 400 * 864e5]) {
    const start = new Date(now + ms), L = S.lines({ title: "  Demo   day ", start }, { timeZone: tz });
    assert.deepEqual(L, { kicker: "REMINDER", top: "", place: "", title: "Demo day", when: R.describeWhen(start, tz), cta: "Tap the link to get reminded" });
    assert.deepEqual(S.lines({ title: "  Demo   day ", start }, { timeZone: tz }), L, "pure: the same reminder, the same lines");
    assert.doesNotMatch(Object.values(L).join(" "), /\b(?:today|tonight|tomorrow|yesterday|now|soon|ago|left|in \d+|\d+ ?(?:min|mins|minutes?|hours?|hrs?|days?|weeks?))\b/i, "no relative time: " + L.when);
  }
  assert.equal(S.lines({ title: "Demo day", start: new Date(now + 864e5) }, { timeZone: tz, joiner: true }).top, "I'm in.", "the joiner's card");

  // Lines that fit, words broken only when they must be, an ellipsis past the last line.
  const m = t => t.length * 10;
  assert.deepEqual(S.wrap("Launch party for Northwind", 120, m), ["Launch party", "for", "Northwind"]);
  assert.deepEqual(S.wrap("Supercalifragilistic", 100, m), ["Supercalif", "ragilistic"]);
  assert.deepEqual(S.wrap("a b c d e f", 30, m, 2), ["a b", "c…"]);
  assert.deepEqual(S.wrap("Book club", 300, m, 2), ["Book club"]);

  // Share the card where the browser can share files, otherwise save it.
  const png = { type: "image/png" }, share = () => {};
  assert.equal(S.canShareFile({ share, canShare: ({ files }) => files[0].type === "image/png" }, png), true, "a phone");
  assert.equal(S.canShareFile({ share, canShare: () => false }, png), false, "can share, but not files");
  assert.equal(S.canShareFile({ share }, png), false, "no canShare");
  assert.equal(S.canShareFile({ canShare: () => true }, png), false, "no share");
  assert.equal(S.canShareFile({ share, canShare: () => { throw new Error("no"); } }, png), false);
  assert.equal(S.canShareFile(undefined, png), false);
  assert.ok(src.includes('(share ? "Share the card" : "Save picture")'));
  assert.ok(src.includes("await navigator.share({ files: [file] })"), "the file alone, which Instagram takes");

  // Snapchat: its own share address with the link. Nothing loads from Snapchat.
  assert.equal(S.snapURL("https://remmynd.space/r/abc?x=1"), "https://www.snapchat.com/share?link=https%3A%2F%2Fremmynd.space%2Fr%2Fabc%3Fx%3D1");
  assert.ok(src.includes('target="_blank" rel="noopener">Snapchat</a>'));

  // "The link is copied." only once it is. Otherwise a Copy link button.
  assert.ok(src.includes("<h2 id=\"st-t\">Card ready.</h2>"));
  assert.ok(src.includes('el.querySelector("#st-t").textContent = ok ? "Card ready. The link is copied." : "Card ready.";'));
  assert.ok(src.includes('el.querySelector(\'[data-k="copy"]\').hidden = !!ok;'));

  // Drawn on a stand-in canvas: everything sits above the lower third, which stays empty for the stickers.
  const texts = [];
  const ctx = { font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, lineCap: "", textAlign: "", textBaseline: "", letterSpacing: "0px",
    fillRect() {}, save() {}, restore() {}, translate() {}, scale() {}, stroke() {}, beginPath() {}, arc() {}, fill() {},
    fillText(t, x, y) { texts.push({ t, x, y, font: this.font }); },
    measureText(t) { return { width: t.length * +(/(\d+)px/.exec(this.font) || [0, 40])[1] * 0.55 }; } };
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, Path2D: globalThis.Path2D };
  globalThis.document = { fonts: { load: async () => [], ready: Promise.resolve() }, documentElement: {}, createElement: () => ({ getContext: () => ctx, toBlob: cb => cb({ type: "image/png" }) }) };
  globalThis.getComputedStyle = () => ({ getPropertyValue: n => ({ "--band": " #0E0F11", "--band-accent": "#FFB52E" })[n] || "#F5F6F7" });
  globalThis.Path2D = class { arc() {} };
  try {
    const start = new Date("2026-12-04T13:30:00Z");
    for (const [title, joiner] of [["Demo day", false], ["Quarterly all-hands with the product, design and engineering teams and a long Q&A", true], ["Supercalifragilisticexpialidocious-and-then-some", false]]) {
      texts.length = 0;
      const blob = await S.draw({ title, start }, { timeZone: tz, joiner });
      assert.equal(blob.type, "image/png");
      const said = texts.map(x => x.t);
      assert.ok(said.includes("REMINDER") && said.includes("Fri 4 Dec, 7:00 PM IST") && said.includes("Tap the link to get reminded") && said.includes("remmynd"), title);
      assert.equal(said.includes("I'm in."), joiner, title);
      for (const x of texts) assert.ok(x.y < 1280 && x.y > 200, title + ": '" + x.t + "' at " + x.y);
      const lines = texts.filter(x => /^700 /.test(x.font));
      for (const x of lines) assert.ok(ctx.measureText.call({ font: x.font }, x.t).width <= 1080 - 224, "the title fits: " + x.t);
      for (let i = 1; i < texts.length; i++) assert.ok(texts[i].y > texts[i - 1].y || texts[i].t === "remmynd", "top to bottom: " + texts[i].t);
    }
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; }
  }
});

test("held ticket: Add to story and Pass it on (ADDENDUM-1, slice 4)", async () => {
  const app = readFileSync(join(root, "public/app.js"), "utf8");
  const line = p => app.split("\n").find(l => l.startsWith(p));
  // On a held ticket, right under the reminder stack. Not on the ticket before Remind me.
  const stack = app.slice(app.indexOf("function stackHTML(c){"), app.indexOf("/* Follow through (step 5)"));
  assert.ok(stack.includes("emailRow(c)+floatRow()+'</div>'+\n    '<div class=\"s-actions two s-pass\"><button type=\"button\" class=\"btn\" id=\"s-story\">'+I.story+'Add to story</button><button type=\"button\" class=\"btn\" id=\"s-pass\">'+I.pass+'Pass it on</button></div>'"), "right under the stack");
  assert.ok(stack.includes("\"Held. You\\'re set.\""), "Held. You're set. stays as it is");
  assert.doesNotMatch(line("function remindHTML(c){") + line("  '<a class=\"remind\" id=\"remind\">"), /s-story|s-pass|Add to story|Pass it on/, "absent before Remind me");
  assert.doesNotMatch(app.slice(app.indexOf("function followHTML(c){"), app.indexOf("function labelFor(")), /s-story|s-pass/, "and once it's time, the ticket asks Done or Not yet instead");

  // Add to story: the joiner's card ("I'm in."), with the link copied inside the tap.
  assert.ok(app.includes('on("#s-story",x=>x.addEventListener("click",()=>{const cb=navigator.clipboard,copied=cb&&cb.writeText?cb.writeText(c.share).then(()=>true,()=>false):Promise.resolve(false);'));
  assert.ok(app.includes('import("/story.js").then(m=>m.open({ev:{title:c.r.t,start:c.start},link:c.share,timeZone:TZ,joiner:true,you:S.rec&&S.rec.you,copied,copy,toast,from:x}))'));

  // Pass it on, run with stand-ins: the share sheet with the title and the link; "Link copied" where there is no sheet.
  const pass = line('  on("#s-pass",');
  const run = async nav => {
    let click = null; const copies = [], c = { r: { t: "Demo day" }, share: "https://remmynd.space/#private-payload" };
    new Function("on", "c", "copy", "navigator", pass)((sel, fn) => fn({ addEventListener: (t, f) => { click = f; } }), c, (...a) => copies.push(a), nav);
    click();
    await new Promise(r => setImmediate(r));
    return copies;
  };
  let shared = null;
  assert.deepEqual(await run({ share: async d => { shared = d; } }), [], "shared, not copied");
  assert.deepEqual(shared, { title: "Demo day", url: "https://remmynd.space/#private-payload" }, "the title and the link; a private link stays the private one");
  assert.deepEqual(await run({}), [["https://remmynd.space/#private-payload", "Link copied"]], "no share sheet: copied");
  assert.deepEqual(await run({ share: async () => { throw Object.assign(new Error("x"), { name: "AbortError" }); } }), [], "closed the sheet: nothing else");
  assert.deepEqual(await run({ share: async () => { throw Object.assign(new Error("x"), { name: "NotAllowedError" }); } }), [["https://remmynd.space/#private-payload", "Link copied"]], "the sheet failed: copied");
  // The link a ticket shares is the one it was opened with: shared, or private for a private link.
  assert.ok(app.includes("const share=linkFor(r,S.key,S.priv);"));
});

test("the count: how many tapped Remind me, only when the host turns it on (ADDENDUM-1, slice 5)", async () => {
  // The link: `c` round-trips, old links read as before, a private link never carries it.
  const ev = { title: "Demo day", start: "2026-12-05 18:00", timeZone: "Asia/Kolkata" };
  const on = R.createLink({ ...ev, count: true }), off = R.createLink(ev);
  const raw = l => JSON.parse(Buffer.from(l.split(/\/r\/|#/).pop(), "base64url").toString());
  assert.equal(raw(on).c, 1);
  assert.equal(R.decode(on).count, true);
  assert.equal("c" in raw(off), false, "an old link is byte for byte the same");
  assert.equal("count" in R.decode(off), false);
  assert.equal("c" in raw(R.createLink({ ...ev, count: true }, { private: true })), false, "a private link never carries it");
  assert.equal(R.fromQuery("t=Demo+day&at=2026-12-05T18:00&tz=Asia/Kolkata&count=1").count, true, "/new: count=1");
  assert.equal("count" in R.fromQuery("t=Demo+day&at=2026-12-05T18:00&tz=Asia/Kolkata"), false);
  const cli = (...args) => execFileSync(process.execPath, [join(root, "bin/remmynd.js"), ...args], { encoding: "utf8" });
  assert.equal(R.decode(cli("Demo day", "--at", "2026-12-05 18:00", "--tz", "Asia/Kolkata", "--count").trim()).count, true, "--count");

  // Hidden under 10. Exact to 999, then rounded down, never up. Rings from 10, 100 and 1,000. Your place, and the first ten.
  assert.deepEqual([0, 9, 10, 128, 999, 1000, 1250, 1999, 12345, 123456].map(R.countLabel), ["", "", "10 in", "128 in", "999 in", "1k in", "1.2k in", "1.9k in", "12.3k in", "123k in"]);
  assert.deepEqual([0, 9, 10, 99, 100, 999, 1000, 50000].map(R.countRings), [0, 0, 1, 1, 2, 2, 3, 3]);
  assert.deepEqual([0, 1, 3, 10, 11, 129].map(R.placeLabel), ["", "#1 · First ten", "#3 · First ten", "#10 · First ten", "#11", "#129"]);

  // The routes, with an in-memory store that keeps D1's rules.
  const C = await import("../worker/count.js");
  const memory = () => {
    const rows = new Map();
    return { rows, ready: async () => {}, get: async k => (rows.get(k) || { n: 0 }).n,
      join: async (k, ends, minute, cap) => { const r = rows.get(k); if (!r) { rows.set(k, { n: 1, ends, win: minute, win_n: 1 }); return 1; }
        if (r.win === minute && r.win_n >= cap) return null; r.n++; r.win_n = r.win === minute ? r.win_n + 1 : 1; r.win = minute; return r.n; },
      clean: async before => { for (const [k, r] of rows) if (r.ends < before) rows.delete(k); } };
  };
  const start = Date.parse("2026-12-05T12:30:00Z"), payload = on.split("/r/")[1], url = "https://remmynd.space/count/" + payload;
  const store = memory(), at = start - 864e5, site = { origin: "https://remmynd.space" };
  const go = (method, { u = url, headers = site, now = at, limiter } = {}) => C.handleCount(new Request(u, { method, headers }), {}, new URL(u), { store, now, limiter });
  let res = await go("GET");
  assert.deepEqual([res.status, await res.json(), res.headers.get("cache-control")], [200, { n: 0 }, "no-store"]);
  assert.equal((await go("POST", { headers: {} })).status, 403, "only this site's pages add one");
  assert.equal((await go("POST", { headers: { origin: "https://elsewhere.example" } })).status, 403);
  res = await go("POST");
  assert.deepEqual([res.status, await res.json(), res.headers.get("cache-control")], [200, { n: 1, you: 1 }, "no-store"]);
  assert.deepEqual(await (await go("POST")).json(), { n: 2, you: 2 });
  assert.deepEqual(await (await go("GET")).json(), { n: 2 });
  assert.equal((await go("GET", { u: "https://remmynd.space/count/" + off.split("/r/")[1] })).status, 404, "no count unless the host turned it on");
  assert.equal((await go("GET", { u: "https://remmynd.space/count/not-a-link" })).status, 404);
  assert.equal((await go("PUT")).status, 405);
  assert.equal((await go("DELETE")).status, 405, "nothing ever takes one away");
  assert.equal((await go("POST", { now: start + 60 * 60e3 })).status, 410, "refused after the end");
  // What is kept: the SHA-256 of the payload, and four numbers.
  const [key, row] = [...store.rows][0];
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(key, await C.countKey(payload));
  assert.deepEqual(Object.keys(row).sort(), ["ends", "n", "win", "win_n"]);
  assert.equal(row.ends, start + 60 * 60e3);
  // 600 joins a minute for one reminder, then 429 until the next minute.
  const busy = memory(), minute = Math.floor(at / 60000) * 60000;
  for (let i = 0; i < C.PER_MINUTE; i++) await C.handleCount(new Request(url, { method: "POST", headers: site }), {}, new URL(url), { store: busy, now: minute + 10 });
  assert.equal((await C.handleCount(new Request(url, { method: "POST", headers: site }), {}, new URL(url), { store: busy, now: minute + 20 })).status, 429);
  assert.deepEqual(await (await C.handleCount(new Request(url, { method: "POST", headers: site }), {}, new URL(url), { store: busy, now: minute + 60e3 })).json(), { n: 601, you: 601 });
  // 20 a minute from one network: Cloudflare's rate limiter, keyed in passing by the address and the count, never stored.
  let asked = null;
  res = await go("POST", { headers: { ...site, "cf-connecting-ip": "203.0.113.9" }, limiter: { limit: async q => { asked = q; return { success: false }; } } });
  assert.equal(res.status, 429);
  assert.equal(asked.key, "203.0.113.9|" + key);
  assert.equal(store.rows.get(key).n, 2, "refused taps add nothing");
  assert.equal((await go("POST", { limiter: { limit: async () => { throw new Error("down"); } } })).status, 200, "if the limiter is down, the minute cap still holds");
  const toml = readFileSync(join(root, "wrangler.toml"), "utf8");
  assert.match(toml, /\[\[ratelimits\]\]\nname = "COUNT_LIMIT"\nnamespace_id = "\d+"\n\n  \[ratelimits\.simple\]\n  limit = 20\n  period = 60\n/);
  // Cleanup: 30 days after the end.
  const ends = store.rows.get(key).ends;
  await C.cleanCounts({}, { store, now: ends + 29 * 864e5 });
  assert.ok(store.rows.has(key), "kept for 30 days");
  await C.cleanCounts({}, { store, now: ends + 31 * 864e5 });
  assert.ok(!store.rows.has(key), "then deleted");
  const index = readFileSync(join(root, "worker/index.js"), "utf8");
  assert.ok(index.includes('if (url.pathname.startsWith("/count/")) return handleCount(request, env, url);'));
  assert.ok(index.includes("if (new Date(event.scheduledTime || Date.now()).getUTCMinutes() === 17) ctx.waitUntil(cleanCounts(env));"), "the cron cleans once an hour");
  const schema = readFileSync(join(root, "worker/schema.sql"), "utf8");
  for (const sql of C.SCHEMA) assert.ok(schema.replace(/\s+/g, " ").includes(sql.replace(/\(key TEXT.*/, "(")), "schema.sql has: " + sql.slice(0, 40));

  // The D1 statements themselves, in a real SQLite where this Node has one.
  let sqlite = null;
  try { sqlite = await import("node:sqlite"); } catch (e) { /* Node 20: the in-memory store above stands in */ }
  if (sqlite && sqlite.DatabaseSync) {
    const db = new sqlite.DatabaseSync(":memory:");
    // Like D1, a statement is compiled when it runs, so a batch can make a table and then its index.
    const d1 = { prepare: sql => { let args = []; const o = { bind: (...a) => { args = a; return o; }, first: async () => db.prepare(sql).get(...args) ?? null, run: async () => db.prepare(sql).run(...args), go: () => db.prepare(sql).run(...args) }; return o; },
      batch: async list => list.map(x => x.go()) };
    const D = C.d1Counts(d1);
    await D.ready();
    assert.equal(await D.get("k"), 0);
    assert.equal(await D.join("k", 5000, 7, 3), 1);
    assert.equal(await D.join("k", 5000, 7, 3), 2);
    assert.equal(await D.join("k", 5000, 7, 3), 3);
    assert.equal(await D.join("k", 5000, 7, 3), null, "the minute's cap");
    assert.equal(await D.join("k", 5000, 8, 3), 4, "a new minute");
    assert.equal(await D.get("k"), 4);
    await D.clean(5001);
    assert.equal(await D.get("k"), 0, "cleaned");
  }

  // The badge and the card: "128 in" and rings from 10, the count read at most once a minute.
  const B = await import("../worker/badge.js"), E = await import("../worker/embed.js");
  const r = R.decode(R.createLink({ title: "Demo day", start: new Date(at + 30 * 3600e3), timeZone: "Asia/Kolkata", host: "Northwind", count: true }));
  const svg = n => B.liveBadgeSVG(r, { now: at, theme: "dark", count: n });
  assert.doesNotMatch(svg(9), /class="cn"|stroke-opacity/, "hidden under 10");
  assert.match(svg(10), /<text class="cn"[^>]*>10 in<\/text>/);
  assert.equal((svg(10).match(/stroke-opacity/g) || []).length, 1);
  assert.equal((svg(128).match(/stroke-opacity/g) || []).length, 2);
  assert.match(svg(1500), />1\.5k in</);
  assert.equal((svg(1500).match(/stroke-opacity/g) || []).length, 3);
  assert.ok(Buffer.byteLength(svg(1500)) < 8192, "still under 8 KB");
  assert.doesNotMatch(B.liveBadgeSVG(r, { now: at, size: "mini", count: 500 }), /class="cn"/, "the one-line badge has no room for it");
  const card = n => E.embedHTML(r, { link: "https://remmynd.space/r/x", origin: "https://remmynd.space", now: at, count: n });
  assert.doesNotMatch(card(9), /em-count|r-count/);
  assert.ok(card(128).includes('<span class="em-count">128 in</span>'));
  assert.equal((card(128).match(/class="r-count"/g) || []).length, 2);
  assert.equal((E.embedHTML(r, { link: "https://remmynd.space/r/x", origin: "https://remmynd.space", now: at, count: 1000, screen: true }).match(/class="r-count"/g) || []).length, 3, "and on a screen");
  const badge = readFileSync(join(root, "worker/badge.js"), "utf8"), embed = readFileSync(join(root, "worker/embed.js"), "utf8");
  assert.ok(badge.includes('const count = r.count && p !== "example" ? await readCount(env, p, { now }) : 0;'));
  assert.ok(badge.includes('"Cache-Control": r.count && state === "far" ? "public, max-age=60" : CACHE[state],'));
  assert.ok(embed.includes("const count = r.count && !example ? await readCount(env, p) : 0;"));
  const ejs = readFileSync(join(root, "public/embed.js"), "utf8"), ecss = readFileSync(join(root, "public/embed.css"), "utf8");
  assert.ok(ejs.includes('box.firstElementChild.append(...old.querySelectorAll(".r-count"));'), "the card's script keeps the rings when it redraws the ring");
  assert.ok(ecss.includes(".em-label:has(.em-count){display:flex;align-items:center}") && ecss.includes("@media (max-width:399px){.em-label .em-count{display:none}}"), "the count beside the countdown from 400 px; the rings below that");
  let reads = 0;
  const counter = { ready: async () => {}, get: async () => { reads++; return 42; } };
  assert.equal(await C.readCount({}, "p1", { store: counter, now: 1e6 }), 42);
  assert.equal(await C.readCount({}, "p1", { store: counter, now: 1e6 + 59e3 }), 42);
  assert.equal(reads, 1, "one read a minute");
  await C.readCount({}, "p1", { store: counter, now: 1e6 + 61e3 });
  assert.equal(reads, 2);

  // The maker: the switch sits under Private link, and the two exclude each other.
  const app = readFileSync(join(root, "public/app.js"), "utf8"), html = readFileSync(join(root, "public/index.html"), "utf8");
  assert.ok(html.indexOf('id="f-count"') > html.indexOf('id="f-private"'));
  assert.ok(app.includes('const syncCount=()=>{F.count.disabled=F.priv.checked;if(F.priv.checked)F.count.checked=false;};syncCount();'));
  assert.ok(app.includes("count:F.count.checked&&!F.priv.checked,"), "made with the count only on a shared link");
  assert.ok(app.includes('F.priv.addEventListener("change",()=>{syncCount();'));
  assert.ok(app.includes('F.count.addEventListener("change",()=>{const m=D.made;if(!m||F.priv.checked)return;'));
  // The device: one POST, kept with the reminder and remembered past a removal. Never for a private link.
  assert.ok(app.includes("const counted=r=>!!r&&r.c===1&&!S.priv&&!S.key;"));
  assert.ok(app.includes('if(done[k]){S.rec.you=done[k];keepRec();return;}'), "counted once on this device");
  assert.ok(app.includes('fetch("/count/"+payloadOf(linkFor(r,null,false)),{method:"POST"})'));
  assert.ok(app.includes("keepRec();c.nd.nudge=false;countMe();"), "on Remind me");
  assert.equal((app.match(/method:"POST"\}\)\.then\(x=>x\.ok\?x\.json\(\):null\)\.then\(j=>\{if\(!j\|\|!j\.you\)/g) || []).length, 1, "one POST, nowhere else");
  // Showing it: "128 in" on the ticket, your place on the held ticket and on your own Story card.
  assert.ok(app.includes("'<span class=\"t-count\"'+(R.countLabel(S.count)?'':' hidden')+'>'+esc(R.countLabel(S.count))+'</span>'"));
  assert.ok(app.includes("(rec.you?'<p class=\"s-you\">'+esc(R.placeLabel(rec.you))+'</p>':'')"));
  const S = await import("../public/story.js");
  assert.equal(S.lines({ title: "Demo day", start: new Date(start) }, { timeZone: "Asia/Kolkata", joiner: true, you: 3 }).place, "#3 · First ten");
  assert.equal(S.lines({ title: "Demo day", start: new Date(start) }, { timeZone: "Asia/Kolkata", joiner: true, you: 129 }).place, "#129");
  assert.equal(S.lines({ title: "Demo day", start: new Date(start) }, { timeZone: "Asia/Kolkata", you: 129 }).place, "", "only on the joiner's card");
});

test("remove, then Remind me again before the 5 seconds are up: the reminder stays", () => {
  const app = readFileSync(join(root, "public/app.js"), "utf8"), lines = app.split("\n");
  const at = p => lines.findIndex(l => l.startsWith(p));
  // The real later() (two lines) and keep(), with stand-in timers and toast.
  const src = [lines[at("const PEND=")], lines[at("function later(")], lines[at("function later(") + 1], lines[at("function keep(")]].join("\n");
  const timers = new Map(); let id = 0;
  const toast = { classList: { set: new Set(["show", "act"]), remove(...c) { c.forEach(x => this.set.delete(x)); } } };
  const { PEND, later, keep } = new Function("$", "toastUndo", "setTimeout", "clearTimeout", src + "; return { PEND, later, keep };")(
    () => toast, () => {}, (fn) => { timers.set(++id, fn); return id; }, t => timers.delete(t));
  const flush = () => { for (const [t, fn] of [...timers]) { timers.delete(t); fn(); } };
  // Removed, then held again: the removal never runs, and its Undo toast goes.
  let removed = 0;
  later("r:abc", () => removed++, () => {}, "Removed. Delete it from your calendar too.");
  assert.ok(PEND.has("r:abc"));
  keep("r:abc");
  flush();
  assert.equal(removed, 0, "the removal was called off");
  assert.ok(!PEND.has("r:abc"));
  assert.equal(toast.classList.set.size, 0, "the Undo toast is put away");
  // Not held again: the removal goes through, as before.
  later("r:def", () => removed++, () => {}, "Removed.");
  keep("r:other");
  flush();
  assert.equal(removed, 1);
  // hold() calls it off before it holds, for this reminder's own key.
  assert.ok(app.includes('function hold(cal){const c=S.ctx;if(S.held||!c)return;keep("r:"+S.rkey);S.held=true;'));
  assert.ok(app.includes('later("r:"+k,()=>forgetRec(k),()=>flip(true),"Removed. Delete it from your calendar too.")'), "Remove waits under the same key");
});

test("last call and the year card (ADDENDUM-1, slice 7)", async () => {
  const app = readFileSync(join(root, "public/app.js"), "utf8"), html = readFileSync(join(root, "public/index.html"), "utf8");
  const line = p => app.split("\n").find(l => l.startsWith(p));
  const { lastCall, yearCount } = new Function(line("function parts(") + line("function offsetMin(") + line("function zonedToUTC(") + line("const dayNum=") + line("const lastCall=") + line("const yearCount=") + "; return { lastCall, yearCount };")();
  const tz = "Asia/Kolkata", at = (y, mo, d, h, mi = 0) => R.zonedTime(y, mo, d, h, mi, tz).getTime();

  // The prompt: tomorrow from 24 hours before, while it's still the day before; today from midnight; an hour for the last hour.
  const start = at(2026, 12, 5, 18), say = now => lastCall(start, now, tz);
  assert.equal(say(at(2026, 12, 4, 17, 59)), "", "more than 24 hours before: nothing");
  assert.equal(say(at(2026, 12, 4, 18)), "Starts tomorrow. Post a card?");
  assert.equal(say(at(2026, 12, 4, 23, 59)), "Starts tomorrow. Post a card?");
  assert.equal(say(at(2026, 12, 5, 0)), "Starts today. Post a card?", "from midnight it's today, never a wrong tomorrow");
  assert.equal(say(at(2026, 12, 5, 16, 59)), "Starts today. Post a card?");
  assert.equal(say(at(2026, 12, 5, 17)), "Starts in an hour. Post a card?");
  assert.equal(say(at(2026, 12, 5, 17, 59)), "Starts in an hour. Post a card?");
  assert.equal(say(start), "", "not once it has started");
  assert.equal(say(at(2026, 12, 6, 9)), "");
  const early = at(2026, 12, 5, 2);
  assert.equal(lastCall(early, at(2026, 12, 4, 3), tz), "Starts tomorrow. Post a card?", "an early start: the day before");
  assert.equal(lastCall(early, at(2026, 12, 5, 0, 30), tz), "Starts today. Post a card?");

  // For the host only: on the ticket of a link made on this device, and in My links. Never in Coming up. No notifications.
  assert.ok(app.includes('if(!S.key&&S.mine==null&&window.remmyndDB){S.mine=false;const me=payloadOf(linkFor(r,null,S.priv));window.remmyndDB.getAll("links").then(ls=>{if(S.r===r&&ls.some(x=>payloadOf(x.share)===me)){S.mine=true;renderBottom();}})'), "made on this device");
  assert.ok(app.includes('const lc=S.mine&&(!S.held||ph==="before")?lastCall(c.start.getTime(),Date.now(),TZ):"";S.lc=lc;'));
  assert.ok(app.includes("b.innerHTML=(lc?'<button type=\"button\" class=\"lastcall\" id=\"t-last\">'+esc(lc)+'</button>':'')+"));
  assert.ok(app.includes('else if(S.ctx&&S.mine&&S.ctx.el.isConnected&&(!S.held||S.phase==="before")&&lastCall(S.ctx.start.getTime(),Date.now(),TZ)!==S.lc)renderBottom();'), "it changes at its times while the page is open");
  const links = app.slice(app.indexOf("function linkRow("), app.indexOf("async function loadLists("));
  assert.ok(links.includes("(lastCall(x.start,now,TZ)?'<button type=\"button\" class=\"li-last\" data-act=\"last\">'+esc(lastCall(x.start,now,TZ))+'</button>':'')"), "My links");
  assert.doesNotMatch(app.slice(app.indexOf("function upRow("), app.indexOf("function linkRow(")), /lastCall|li-last/, "not in Coming up: those aren't the host's");
  assert.ok(app.includes('if(act==="last")return lastCard(share,{title:x.title,start:new Date(x.start)},document.activeElement);'));
  assert.ok(app.includes('import("/story.js").then(m=>m.open({ev,link,timeZone:TZ,lastCall:true,copied,copy,toast,from}))'));
  for (const f of ["public/sw.js", "public/push.js", "worker/push.js"]) assert.doesNotMatch(readFileSync(join(root, f), "utf8"), /last ?call|Post a card/i, f + ": no new notifications");

  // The card: "Last call" above the title, with the date and time, never "tomorrow" or "in an hour".
  const S = await import("../public/story.js");
  for (const ms of [30 * 60e3, 5 * 3600e3, 20 * 3600e3]) {
    const when = new Date(Date.now() + ms), L = S.lines({ title: "Demo day", start: when }, { timeZone: tz, lastCall: true });
    assert.equal(L.top, "Last call");
    assert.equal(L.when, R.describeWhen(when, tz));
    assert.doesNotMatch(Object.values(L).join(" "), /\b(?:today|tonight|tomorrow|now|soon|left|in an hour|in \d+|\d+ ?(?:min|minutes?|hours?|days?))\b/i);
  }
  assert.equal(S.lines({ title: "Demo day", start: new Date() }, { timeZone: tz }).top, "", "the host's usual card has no line");

  // The year: kept of due this year, from this device's own records, counted as the month is. No streaks.
  const now = at(2026, 11, 14, 12);
  const recs = [
    { start: at(2026, 3, 10, 9), state: "kept", doneAt: at(2026, 3, 10, 10) },        // kept this year
    { start: at(2025, 12, 30, 9), state: "kept", doneAt: at(2025, 12, 30, 10) },      // kept last year: not this year's
    { start: at(2026, 6, 1, 9), state: "held" },                                      // over, not kept
    { start: at(2026, 8, 1, 9), state: "dropped" },                                   // dropped: due, not kept
    { start: at(2026, 12, 20, 9), state: "held" },                                    // later this year: not yet
    { start: at(2025, 12, 31, 23, 30), state: "kept", doneAt: at(2026, 1, 1, 0, 10) } // marked done on 1 January
  ];
  assert.deepEqual(yearCount(recs, now, tz), { k: 2, n: 4, y: 2026 });
  assert.deepEqual(yearCount([], now, tz), { k: 0, n: 0, y: 2026 });
  assert.equal(S.yearLine({ k: 41, n: 47, y: 2026 }), "Kept 41 of 47 in 2026");
  assert.ok(html.includes('<button type="button" class="kept" id="kept" aria-label="Share your year" hidden>'));
  assert.ok(app.includes('$("#kept").addEventListener("click",e=>{const b=e.currentTarget,yc=yearCount(L.recs,Date.now(),TZ);import("/story.js").then(m=>m.openYear({...yc,toast,from:b}))'), "from L.recs, this device's own list");
  for (const f of ["public/app.js", "public/story.js"]) assert.doesNotMatch(readFileSync(join(root, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""), /streak/i, f + ": no streaks");

  // Both cards drawn on a stand-in canvas: everything above the lower third.
  const texts = [];
  const ctx = { font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, lineCap: "", textAlign: "", textBaseline: "", letterSpacing: "0px",
    fillRect() {}, save() {}, restore() {}, translate() {}, scale() {}, stroke() {}, beginPath() {}, arc() {}, fill() {},
    fillText(t, x, y) { texts.push({ t, y }); }, measureText(t) { return { width: t.length * +(/(\d+)px/.exec(this.font) || [0, 40])[1] * 0.55 }; } };
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, Path2D: globalThis.Path2D };
  globalThis.document = { fonts: { load: async () => [], ready: Promise.resolve() }, documentElement: {}, createElement: () => ({ getContext: () => ctx, toBlob: cb => cb({ type: "image/png" }) }) };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "#0E0F11" });
  globalThis.Path2D = class { arc() {} };
  try {
    await S.draw({ title: "Demo day", start: new Date(start) }, { timeZone: tz, lastCall: true });
    assert.ok(texts.some(x => x.t === "Last call") && texts.some(x => x.t === "Sat 5 Dec, 6:00 PM IST"));
    for (const x of texts) assert.ok(x.y < 1280, "'" + x.t + "' at " + x.y);
    texts.length = 0;
    assert.equal((await S.drawYear({ k: 41, n: 47, y: 2026 })).type, "image/png");
    assert.equal(texts.filter(x => x.t !== "remmynd").map(x => x.t).join(" "), "Kept 41 of 47 in 2026");
    for (const x of texts) assert.ok(x.y < 1280, "'" + x.t + "' at " + x.y);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; }
  }
});

test("follow through: the re-plan sheet's choices", () => {
  const app = readFileSync(join(root, "public/app.js"), "utf8");
  const line = p => app.split("\n").find(l => l.startsWith(p));
  const replanOptions = new Function(line("function parts(") + line("function offsetMin(") + line("function zonedToUTC(") + line("const replanOptions=") + "; return replanOptions;")();
  const tz = "Asia/Kolkata", at = (y, mo, d, h, mi = 0) => R.zonedTime(y, mo, d, h, mi, tz).getTime();
  const show = now => replanOptions(now, tz).map(o => [o.key, o.at]);
  // Wednesday 11 Nov 2026, 10:00: in 10 minutes, tonight at 8, tomorrow at 9, Monday at 9.
  assert.deepEqual(show(new Date(at(2026, 11, 11, 10))), [["in10", at(2026, 11, 11, 10, 10)], ["tonight", at(2026, 11, 11, 20)], ["tomorrow", at(2026, 11, 12, 9)], ["monday", at(2026, 11, 16, 9)]]);
  // After 7:00 PM there is no "tonight".
  assert.deepEqual(show(new Date(at(2026, 11, 11, 19, 5))).map(o => o[0]), ["in10", "tomorrow", "monday"]);
  // On a Sunday, tomorrow is Monday: one choice, not two.
  assert.deepEqual(show(new Date(at(2026, 11, 15, 10))).map(o => o[0]), ["in10", "tonight", "tomorrow"]);
  // On a Monday, "Monday" means next week's.
  assert.equal(show(new Date(at(2026, 11, 16, 10))).find(o => o[0] === "monday")[1], at(2026, 11, 23, 9));
  const html = readFileSync(join(root, "public/index.html"), "utf8");
  for (const w of ["Not yet? Pick when.", "We'll bring it back then, one tap from the link.", "Pick a time", "Drop this reminder",
    "How it looks in chats", "Scan to send it to your phone", "No account. The reminder travels in the link.", "Download QR code"]) assert.ok(html.includes(w), "index.html says: " + w);
  for (const w of ["Open the link", "Directions", "Not yet", "Done", "We ask once whether you made it. Then we stop.", "Starting now", " · fresh start"]) assert.ok(app.includes(w), "app.js says: " + w);
});

test("sleep-safe: the 9 AM alert reads as already started", async () => {
  const src = readFileSync(join(root, "public/sw.js"), "utf8");
  const viewSrc = src.slice(src.indexOf("const short ="), src.indexOf("const PLATFORM_HAS_ACTIONS"));
  const view = new Function(viewSrc + "; return view;")();
  const start = Date.parse("2026-12-10T22:22:00Z");
  const v = view({ kind: "after", title: "Launch", start, at: start + 5 * 3600e3, place: "https://lu.ma/x" });
  assert.match(v.title, /^Launch started at /);
  assert.equal(v.body, "Tap to open lu.ma/x");
});

/* ---------- step 8: the website ---------- */

const PAGES = ["why", "hosts", "pricing", "launch", "docs", "privacy", "install", "roadmap", "press", "about", "open", "blog", "blog/since-2-0", "changelog", "host"];
const pageFile = p => p === "404" ? "public/404.html" : "public/" + p + "/index.html";
const readPage = p => readFileSync(join(root, pageFile(p)), "utf8");
const squash = s => s.replace(/\s+/g, " ").replace(/> </g, "><").trim();
const cut = (html, re) => { const m = re.exec(html); assert.ok(m, "missing " + re); return squash(m[0]); };
const visible = html => html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ");

test("website: every page shares one header, footer and menu", () => {
  const all = [...PAGES, "404"];
  const header = p => cut(readPage(p), /<header class="site-head">[\s\S]*?<\/header>/).replace(/ aria-current="page"/g, "");
  const footer = html => cut(html, /<footer class="site-foot">[\s\S]*?<\/footer>/);
  const menu = html => cut(html, /<nav class="menu-links"[\s\S]*?<\/nav>/);
  const app = readFileSync(join(root, "public/index.html"), "utf8");
  for (const p of all) {
    assert.equal(header(p), header("why"), p + ": the header differs from /why");
    assert.equal(footer(readPage(p)), footer(app), p + ": the footer differs from the app's");
    assert.equal(menu(readPage(p)), menu(app), p + ": the menu differs from the app's");
  }
  // The menu: Why, For hosts, Pricing, Docs, Roadmap, GitHub, and the theme switch (spec section 7).
  assert.deepEqual([...menu(app).matchAll(/>([^<]+)<\/a>/g)].map(m => m[1]), ["Why", "For hosts", "Pricing", "Docs", "Roadmap", "GitHub"]);
  assert.match(app, /id="menu"[\s\S]*aria-labelledby="theme-m"[\s\S]*aria-labelledby="sound-m"[\s\S]*id="install"/, "the app's menu has the theme, sound and Install");
  assert.ok(footer(app).includes('A free tool by <a href="https://zoof04.com">Zoof04 Inc.</a> MIT licence.'), "footer words, spec section 9 as changed by the owner");

  const here = { why: "/why", hosts: "/hosts", pricing: "/pricing", docs: "/docs", roadmap: "/roadmap", install: "/install" };
  for (const p of all) {
    const html = readPage(p);
    const current = [...cut(html, /<header class="site-head">[\s\S]*?<\/header>/).matchAll(/href="([^"]+)" aria-current="page"/g)].map(m => m[1]);
    assert.deepEqual(current, here[p] ? [here[p]] : [], p + ": the header marks the page it is on");
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, p + ": one h1");
    assert.match(html, /<title>[^<]+ · remmynd<\/title>/, p + ": title");
    assert.match(html, /<meta name="description" content="[^"]{40,}">/, p + ": description");
    if (p === "404") assert.match(html, /<meta name="robots" content="noindex">/);
    else assert.match(html, new RegExp('<link rel="canonical" href="https://remmynd\\.space/' + p + '">'), p + ": canonical address without a slash");
    assert.match(html, /<script>try\{var t=localStorage\.getItem\("rm:theme"\)[\s\S]*<link rel="stylesheet" href="\/app\.css">\n<link rel="stylesheet" href="\/site\.css">\n<script src="\/site\.js" defer><\/script>/, p + ": theme before styles, then app.css, site.css and site.js");
    assert.match(html, /<body class="site">\n<a class="skip" href="#main">Skip to content<\/a>[\s\S]*<main id="main">/, p + ": skip link to the main content");
    assert.ok(!/\sstyle="|<style[\s>]/.test(html), p + ": no inline styles");
    // Every address on remmynd.space that a page links to exists.
    for (const [, href] of html.matchAll(/\shref="(\/[^"#]*)[^"]*"/g)) {
      // Addresses the Worker answers rather than a file; their own tests check them.
      if (href === "/" || /^\/\?/.test(href) || /^\/(changelog|stats|new|example)$/.test(href) || /^\/(embed\/example|b\/example\.svg)(\?|$)/.test(href)) continue;
      const f = href.split("?")[0].slice(1);
      assert.ok(existsSync(join(root, "public", f)) && statSync(join(root, "public", f)).isFile() || existsSync(join(root, "public", f, "index.html")), p + " links to " + href + ", which doesn't exist");
    }
    for (const [, id] of html.matchAll(/\shref="#([^"]+)"/g)) assert.ok(html.includes('id="' + id + '"'), p + " links to #" + id + ", which isn't on the page");
  }

  // The sitemap lists the home page and every page, and nothing else.
  const sitemap = [...readFileSync(join(root, "public/sitemap.xml"), "utf8").matchAll(/<loc>https:\/\/remmynd\.space\/([^<]*)<\/loc>/g)].map(m => m[1]);
  assert.deepEqual(sitemap.sort(), ["", ...PAGES].sort());
  // Folders are served without the slash, and CHANGELOG.md is bundled as text for /changelog.
  const toml = readFileSync(join(root, "wrangler.toml"), "utf8");
  assert.match(toml, /^html_handling = "drop-trailing-slash"$/m);
  assert.match(toml, /\[\[rules\]\]\ntype = "Text"\nglobs = \["\*\*\/\*\.md"\]/);
  // llms.txt describes /new with every parameter.
  const llms = readFileSync(join(root, "public/llms.txt"), "utf8");
  assert.match(llms, /^# remmynd\n\n> /);
  for (const k of ["t", "at", "tz", "d", "l", "n", "h"]) assert.ok(llms.includes("- `" + k + "`: "), "llms.txt explains " + k);
  // The site's styles use token names only.
  assert.doesNotMatch(readFileSync(join(root, "public/site.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""), /#[0-9a-f]{3,8}\b|rgba?\(/i, "site.css uses token names, not raw colours");
});

test("pricing: the page's prices, limits, trial and launch code are the server's own", async () => {
  const P = await import("../worker/pro.js"), X = await import("../worker/challenges.js"), D = await import("../worker/drops.js"), C = await import("../worker/chat.js");
  const html = readPage("pricing"), text = visible(html).replace(/\s+/g, " ");
  const { monthly: m, yearly: y } = P.PLANS;
  for (const w of [m.price + " a month", y.price + " a year", y.save, y.monthly + " a month", P.TRIAL_DAYS + " days free"]) assert.ok(text.includes(w), "/pricing says: " + w);
  assert.equal("$" + (parseFloat(y.price.slice(1)) / 12).toFixed(2), y.monthly, "the yearly plan's monthly figure is its price over twelve");
  // The free plan's limits and Pro's ceilings, as the server enforces them.
  const F = P.FREE;
  for (const w of [F.live + " live launch page, reaching your first " + F.reach + " followers", F.challenges + " challenge, " + F.drops + " drops and " + F.dares + " dares of your own at a time", F.chatFiles + " chat photos and voice notes a day",
    "Up to " + X.CHALLENGE_LIMITS.perUser + " challenges, " + D.DROP_LIMITS.waiting + " drops and " + D.DROP_LIMITS.dares + " dares of your own at a time", C.LIMITS.perDay + " chat photos and voice notes a day"]) assert.ok(text.includes(w), "/pricing says: " + w);
  // The launch code, its plan and its end date.
  assert.ok(text.includes(P.LAUNCH.code) && text.includes(P.LAUNCH.endsText) && text.includes(P.LAUNCH.percent + "% off your first year"), "the launch offer as worker/pro.js LAUNCH has it");
  assert.match(html, /<p class="offer" id="offer" hidden>/, "the offer stays hidden until /api/pro says it's on offer");
  // Still free: the approved lines.
  assert.ok(text.includes("Your reminder lives in the link and on your device. For phone alerts we keep only an anonymous ping time, deleted once it's sent."));
  assert.ok(text.includes("free, with no account and no tracking"));
  // The script: our own server only, the same code key as the account sheet, and the way into checkout the app reads.
  const js = readFileSync(join(root, "public/pricing.js"), "utf8"), acct = readFileSync(join(root, "public/account.js"), "utf8"), app = readFileSync(join(root, "public/app.js"), "utf8");
  assert.doesNotMatch(js, /https?:\/\//, "pricing.js talks only to remmynd.space");
  assert.ok(js.includes('fetch("/api/pro"') && js.includes('"/?pro=" + bill'));
  assert.ok(js.includes('const KEY = "rm:code"') && acct.includes('const CODE_KEY = "rm:code"'), "one key for the launch code");
  assert.ok(app.includes("m.fromLink(") && acct.includes('if (pro === "yearly" || pro === "monthly") return proStart(pro, code);'), "the app opens checkout from /?pro=");
  assert.ok(acct.includes('href="/pricing"'), "the account sheet links to /pricing");
  // A free limit in a chat points to /pricing.
  assert.ok(readFileSync(join(root, "public/chat.js"), "utf8").includes('j.need === "pro"'));
});

test("website: about, open numbers and the blog", () => {
  // The footer's company links are remmynd's own pages now, on the site and in the app.
  for (const html of [readPage("about"), readFileSync(join(root, "public/index.html"), "utf8")])
    assert.ok(html.includes('<span class="label" id="f-company">Company</span><a href="/about">About</a><a href="/blog">Blog</a><a href="/open">Open numbers</a><a href="/press">Press</a><a href="/privacy">Privacy</a></nav>'));
  const about = readPage("about");
  assert.ok(about.includes("remmynd is made by Zoof04 Inc."));
  assert.ok(about.includes('href="mailto:connect@zoof04.com"') && about.includes("/blob/main/docs/PRINCIPLES.md"));
  for (const p of ["The link is the product.", "Free, no account needed, no tracking.", "Honest buttons.", "Small on purpose.", "Calm, plain language.", "Open by default."]) assert.ok(about.includes("<b>" + p + "</b>"), "/about lists the principle: " + p);
  // /open repeats the approved privacy sentences word for word.
  const open = readPage("open");
  assert.ok(open.includes("Your reminder lives in the link and on your device. For phone alerts we keep only an anonymous ping time, deleted once it's sent."));
  // The blog lists every post, newest first, and each post says when it was written.
  const blog = readPage("blog"), posts = [...blog.matchAll(/<li><a href="(\/blog\/[^"]+)"><time datetime="(\d{4}-\d{2}-\d{2})">/g)];
  assert.ok(posts.length >= 1);
  assert.deepEqual(posts.map(m => m[2]), posts.map(m => m[2]).slice().sort().reverse(), "newest first");
  for (const [, href, date] of posts) {
    const post = readPage(href.slice(1));
    assert.ok(post.includes('<time datetime="' + date + '">'), href + " is dated");
    assert.ok(post.includes('<a class="u" href="/blog">Blog</a>'), href + " links back to the blog");
  }
  const sitemap = readFileSync(join(root, "public/sitemap.xml"), "utf8");
  for (const p of ["/about", "/open", "/blog", ...posts.map(m => m[1])]) assert.ok(sitemap.includes("<loc>https://remmynd.space" + p + "</loc>"), "sitemap lists " + p);
});

test("website: every figure is real and checkable", async () => {
  // /why: only the section 10 figures, each with its source linked (docs/v2/SPEC.md).
  const why = readPage("why");
  const sources = {
    s1: "https://doi.org/10.1007/s00426-020-01357-6",
    s2: "https://eprints.whiterose.ac.uk/id/eprint/107519/",
    s3: "https://bmjopen.bmj.com/content/6/10/e012116.full",
    s4: "https://marketing.wharton.upenn.edu/wp-content/uploads/2016/10/nickerson20and20rogers_FINAL.pdf",
    s5: "https://www.frontiersin.org/journals/psychology/articles/10.3389/fpsyg.2020.01278/full",
  };
  for (const [id, url] of Object.entries(sources)) assert.ok(why.includes('<li id="' + id + '"><a href="' + url + '">'), "/why links source " + id);
  for (const fig of ["50 to 80 percent of everyday memory failures", "8 percent of healthy young adults", "24 percent did", "from 54 to 67 percent across 21 studies",
    "by 25 percent, a single one by 6", "about half the time", "turnout rose 4.1 points among those reached", "The plain reminder call did nothing."]) assert.ok(why.includes(fig), "/why says: " + fig);
  assert.ok(why.includes("An honest limit: these studies come from clinics, elections and laboratories, not from reminder links. They tell us what to build. They do not promise a number for remmynd."));
  // No other number on /why: the figures, the years and volumes of the sources, and the source marks 1 to 5.
  const allowed = new Set(["50", "80", "8", "24", "54", "67", "21", "25", "6", "4.1", "1998", "2021", "2016", "2010", "2020", "10", "9", "2", "1", "3", "4", "5"]);
  const main = visible(why.slice(why.indexOf("<main"), why.indexOf("</main>")));
  for (const n of main.match(/\d+(?:\.\d+)?/g)) assert.ok(allowed.has(n), "/why shows " + n + ", which isn't one of the section 10 figures");

  // No invented social proof anywhere on the site.
  const invented = /trusted by|testimonial|\bfunding\b|backed by|seed round|as seen (in|on)|\d[\d,.]*\s*[kKmM]?\+?\s+(users|customers|teams|companies)\b/i;
  for (const p of [...PAGES, "404"]) assert.doesNotMatch(visible(readPage(p)), invented, p + " makes a claim we can't check");
  assert.doesNotMatch(visible(readFileSync(join(root, "public/index.html"), "utf8")), invented);

  // /hosts: the test count is this suite's, the live tiles start hidden, and the QR code is a real one.
  const hosts = readPage("hosts");
  const tests = readdirSync(join(root, "test")).filter(f => f.endsWith(".test.js")).reduce((n, f) => n + (readFileSync(join(root, "test", f), "utf8").match(/^test\(/gm) || []).length, 0);
  assert.ok(hosts.includes('<b id="tests">' + tests + "</b>"), "the tests tile on /hosts says " + tests + ", the number of tests in test/");
  assert.match(hosts, /<div data-stat="stars" hidden>[\s\S]*<div data-stat="downloads" hidden>/, "live tiles stay hidden until their number arrives");
  assert.ok(hosts.includes("&lt; 75 KB</b><span>of app code, compressed."), "the size tile matches the budget test above");
  // /open: every number is one a test or the live data keeps true.
  const open = readPage("open");
  assert.ok(open.includes('<b id="open-tests">' + tests + "</b>"), "/open counts the same tests");
  assert.match(open, /<div data-stat="stars" hidden>[\s\S]*<div data-stat="downloads" hidden>/);
  assert.ok(open.includes("&lt; 75 KB</b><span>of app code on a first visit, compressed") && open.includes("&lt; 150 KB</b><span>for the whole first visit, fonts included"), "the budgets the size test enforces");
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.ok(!pkg.dependencies || !Object.keys(pkg.dependencies).length, "0 runtime dependencies, as /open says");
  assert.ok(open.includes("<b>0</b><span>runtime dependencies in the npm package</span>"));
  const openNums = visible(open.slice(open.indexOf("<main"), open.indexOf("</main>"))).match(/\d+(?:\.\d+)?/g);
  assert.equal((await import("../worker/count.js")).KEEP_MS, 30 * 864e5, "the 30 days /open quotes: a count is deleted 30 days after the event");
  assert.deepEqual([...new Set(openNums)].sort(), [...new Set([String(tests), "75", "150", "0", "30"])].sort(), "/open shows no number a test doesn't keep true");
  const { qrSVG } = await import("../public/qr.js");
  assert.ok(hosts.includes(qrSVG("https://remmynd.space/example", { label: "QR code that opens an example reminder" })), "the QR code on /hosts is drawn by qr.js for remmynd.space/example");

  // Every release date the site gives matches the changelog.
  for (const [, v, y, mo, d] of readFileSync(join(root, "CHANGELOG.md"), "utf8").matchAll(/^## \[(\d+\.\d+\.\d+)\] - (\d{4})-(\d{2})-(\d{2})$/gm)) {
    const words = Number(d) + " " + new Date(Date.UTC(+y, +mo - 1, 1)).toLocaleString("en-GB", { month: "long", timeZone: "UTC" }) + " " + y;
    assert.ok(readPage("roadmap").includes("v" + v + "<br><span>" + words + "</span>"), "roadmap gives " + v + " as " + words);
    assert.ok(readPage("press").includes(v + " on " + words), "press gives " + v + " as " + words);
  }
  assert.ok(readPage("press").includes("Current version</th><td>" + R.VERSION + " on "), "press names the current version");
  // The roadmap links to GitHub Issues: the repository has no Discussions.
  assert.ok(readPage("roadmap").includes('href="https://github.com/Remmynd/remmynd/issues">Suggest on GitHub'));
});

test("worker: /changelog renders CHANGELOG.md inside the site page, escaped", async () => {
  const { renderChangelog } = await import("../worker/changelog.js");
  const md = [
    "# Changelog", "", "Intro with [a doc](docs/RELEASING.md) and [Keep](https://keepachangelog.com/).", "",
    "## [Unreleased]", "", "### Added", "",
    "- `remmynd.space/r/…` links and **bold**", "  carried on to a second line.",
    "- Hostile <script>alert(1)</script> and [bad](javascript:steal) and `<b>code</b>`", "",
    "## [1.0.0] - 2026-11-09", "", "- First.", "",
    "[Unreleased]: https://github.com/Remmynd/remmynd/compare/v1.0.0...HEAD",
  ].join("\n");
  const html = renderChangelog(md);
  assert.ok(!html.includes("<h1"), "the page has its own h1");
  assert.ok(html.includes('<p>Intro with <a href="https://github.com/Remmynd/remmynd/blob/main/docs/RELEASING.md">a doc</a> and <a href="https://keepachangelog.com/">Keep</a>.</p>'));
  assert.ok(html.includes('<h2 id="unreleased">Unreleased</h2>'));
  assert.ok(html.includes('<h2 id="1-0-0">1.0.0 <span>2026-11-09</span></h2>'));
  assert.ok(html.includes("<h3>Added</h3>"));
  assert.ok(html.includes("<li><code>remmynd.space/r/…</code> links and <strong>bold</strong> carried on to a second line.</li>"));
  assert.ok(html.includes("Hostile &lt;script&gt;alert(1)&lt;/script&gt; and bad and <code>&lt;b&gt;code&lt;/b&gt;</code>"), "markup stays text and javascript: links are dropped");
  assert.ok(!/<script|javascript:/i.test(html));
  assert.ok(!html.includes("compare/v1.0.0"), "reference lines are not shown");
  assert.ok(!renderChangelog("# C\n\n## [Unreleased]\n\n## [2.0.0] - 2026-11-11\n\n- New.\n").includes("Unreleased"), "an empty Unreleased section is left out");

  const worker = (await import("../worker/index.js")).default;
  const shell = readPage("changelog");
  const env = { ASSETS: { fetch: req => new URL(req.url).pathname === "/changelog"
    ? new Response(shell, { headers: { "content-type": "text/html; charset=utf-8", etag: '"c"' } }) : new Response("nope", { status: 404 }) } };
  const saved = globalThis.HTMLRewriter;
  globalThis.HTMLRewriter = TestRewriter;
  try {
    const res = await worker.fetch(new Request("https://remmynd.space/changelog"), env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("etag"), null);
    const page = await res.text();
    const real = renderChangelog(readFileSync(join(root, "CHANGELOG.md"), "utf8"));
    assert.ok(page.includes('<div class="prose log" id="log">' + real + "</div>"), "the rendered changelog fills #log");
    assert.ok(!page.includes("Read the changelog"), "the fallback line is replaced");
    assert.ok(page.includes('<footer class="site-foot">') && page.includes('<header class="site-head">'), "inside the site's header and footer");
    assert.match(real, /<h2 id="1-0-0">1\.0\.0 <span>2026-11-09<\/span><\/h2>/);
    assert.equal((await worker.fetch(new Request("https://remmynd.space/changelog", { method: "POST" }), env)).status, 405);
  } finally { globalThis.HTMLRewriter = saved; }
});

test("worker: /stats asks GitHub and npm itself, and gives null when it can't", async () => {
  const { fetchStats, statsResponse } = await import("../worker/stats.js");
  const asked = [];
  const ok = async (url, init) => {
    asked.push([url, init]);
    if (url === "https://api.github.com/repos/Remmynd/remmynd") return Response.json({ stargazers_count: 12, name: "remmynd" });
    if (url === "https://api.npmjs.org/downloads/point/last-week/remmynd") return Response.json({ downloads: 3456 });
    throw new Error("unexpected " + url);
  };
  assert.deepEqual(await fetchStats(ok), { stars: 12, downloads: 3456 });
  for (const [, init] of asked) assert.deepEqual(Object.keys(init.headers).sort(), ["Accept", "User-Agent"], "nothing about the visitor is sent");

  const broken = async url => url.includes("github") ? new Response("rate limited", { status: 403 }) : new Response("not json");
  assert.deepEqual(await fetchStats(broken), { stars: null, downloads: null });
  assert.deepEqual(await fetchStats(async () => { throw new Error("offline"); }), { stars: null, downloads: null });
  assert.deepEqual(await fetchStats(async () => Response.json({ stargazers_count: "12", downloads: -1 })), { stars: null, downloads: null });

  const full = await statsResponse(new Request("https://remmynd.space/stats"), {}, null, ok);
  assert.equal(full.headers.get("cache-control"), "public, max-age=3600");
  assert.match(full.headers.get("content-type"), /^application\/json/);
  assert.deepEqual(await full.json(), { stars: 12, downloads: 3456 });
  const part = await statsResponse(new Request("https://remmynd.space/stats"), {}, null, async url => url.includes("github") ? ok(url, {}) : new Response("", { status: 500 }));
  assert.equal(part.headers.get("cache-control"), "public, max-age=300", "a gap is tried again sooner");
  assert.deepEqual(await part.json(), { stars: 12, downloads: null });
  assert.equal((await statsResponse(new Request("https://remmynd.space/stats", { method: "POST" }), {}, null, ok)).status, 405);

  // The route, through the Worker.
  const worker = (await import("../worker/index.js")).default;
  const realFetch = globalThis.fetch;
  globalThis.fetch = ok;
  try { assert.deepEqual(await (await worker.fetch(new Request("https://remmynd.space/stats"), {}, { waitUntil() {} })).json(), { stars: 12, downloads: 3456 }); }
  finally { globalThis.fetch = realFetch; }
  // The service worker never caches it, and the page asks only remmynd.space.
  assert.match(readFileSync(join(root, "public/sw.js"), "utf8"), /url\.pathname === "\/stats"\) return;/);
  assert.match(readFileSync(join(root, "public/site.js"), "utf8"), /fetch\("\/stats"\)/);
});

test("website: site.js shares the app's theme code and runs", () => {
  const site = readFileSync(join(root, "public/site.js"), "utf8"), app = readFileSync(join(root, "public/app.js"), "utf8");
  const theme = js => /const PAPER=[\s\S]*?b\.dataset\.themeSet===t\)\)\);\}/.exec(js)[0];
  assert.equal(theme(site), theme(app), "site.js and app.js apply the theme the same way");
  assert.doesNotThrow(() => new Function(site), "public/site.js has a syntax error");

  // Run it against a small fake page: the menu opens and closes, and a missing number keeps its tile hidden.
  const el = (extra = {}) => { const e = { hidden: false, attrs: {}, on: {}, dataset: {}, textContent: "", focus() { focused = e; }, ...extra };
    e.setAttribute = (k, v) => { e.attrs[k] = v; }; e.addEventListener = (k, f) => { e.on[k] = f; }; return e; };
  let focused = null;
  const link = el(), x = el(), menu = el({ hidden: true }), btn = el(), docKeys = {};
  menu.querySelector = () => link; menu.querySelectorAll = () => [link, x];
  const stars = el({ hidden: true, dataset: { stat: "stars" } }), downloads = el({ hidden: true, dataset: { stat: "downloads" } });
  for (const t of [stars, downloads]) { const b = el(); t.querySelector = () => b; t.b = b; }
  const byId = { "#menu": menu, "#menu-btn": btn, "#menu-x": x };
  const document = { documentElement: { dataset: {} }, activeElement: btn,
    querySelector: s => byId[s] || null,
    querySelectorAll: s => s === "[data-stat]" ? [stars, downloads] : [],
    addEventListener: (k, f) => { docKeys[k] = f; } };
  let answer;
  const fetch = url => { assert.equal(url, "/stats"); return Promise.resolve({ ok: true, json: () => Promise.resolve(answer) }); };
  answer = { stars: 1234, downloads: null };
  new Function("document", "localStorage", "fetch", "navigator", site)(document, { getItem: () => null }, fetch, {});
  btn.on.click();
  assert.equal(menu.hidden, false);
  assert.equal(btn.attrs["aria-expanded"], "true");
  assert.equal(focused, link, "the first link takes focus");
  docKeys.keydown({ key: "Escape" });
  assert.equal(menu.hidden, true);
  assert.equal(focused, btn, "focus goes back to the Menu button");
  return new Promise(r => setTimeout(r, 0)).then(() => {
    assert.equal(stars.hidden, false);
    assert.equal(stars.b.textContent, "1,234");
    assert.equal(downloads.hidden, true, "a missing number keeps its tile hidden");
  });
});

/* ---------- step 9: polish ---------- */

test("accessibility: every token colour pair meets WCAG AA in both themes", () => {
  const css = readFileSync(join(root, "docs/v2/tokens.css"), "utf8");
  const block = re => Object.fromEntries([...re.exec(css)[1].matchAll(/--([\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
  const light = block(/:root\s*{([\s\S]*?)\n}/), dark = { ...light, ...block(/:root\[data-theme="dark"\]\s*{([\s\S]*?)\n}/) };
  const rgb = v => { const h = /^#([0-9a-f]{6})$/i.exec(v); if (h) return [0, 2, 4].map(i => parseInt(h[1].slice(i, i + 2), 16)).concat(1);
    const m = /^rgba?\(([^)]+)\)$/.exec(v); assert.ok(m, "a colour: " + v); const p = m[1].split(",").map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; };
  const over = (fg, bg) => fg.slice(0, 3).map((c, i) => c * fg[3] + bg[i] * (1 - fg[3])).concat(1);
  const lum = c => c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  // [text, background, minimum]: every pairing the app and the website use for text.
  const pairs = [["ink", "paper", 4.5], ["ink", "card", 4.5], ["ink", "well", 4.5], ["ink-2", "paper", 4.5], ["ink-2", "card", 4.5], ["ink-2", "hairline", 4.5],
    ["muted", "paper", 4.5], ["muted", "card", 4.5], ["muted", "well", 4.5], ["paper", "ink", 4.5], ["on-moment", "moment", 4.5], ["on-moment-tint", "moment-tint", 4.5],
    ["on-band", "band", 4.5], ["on-band-muted", "band", 4.5], ["band-accent", "band", 3]];
  for (const [name, t] of [["light", light], ["dark", dark]]) for (const [fg, bg, min] of pairs) {
    const base = rgb(t.card), b = over(rgb(t[bg]), base), f = over(rgb(t[fg]), b), r = ratio(f, b);
    assert.ok(r >= min, `${name}: --${fg} on --${bg} is ${r.toFixed(2)}:1, under ${min}:1`);
  }
});

test("accessibility: tap targets, dialogs, headings and focus", () => {
  const app = readFileSync(join(root, "public/app.css"), "utf8"), site = readFileSync(join(root, "public/site.css"), "utf8"), js = readFileSync(join(root, "public/app.js"), "utf8");
  // 44 px targets (spec section 3) on every control that has its own size.
  for (const [css, sel, prop] of [[app, ".seg button", "min-height"], [app, ".tabs a", "min-height"], [app, ".foot-grid nav a", "min-height"], [app, ".foot-grid nav a", "min-width"],
    [app, ".t-where", "min-height"], [app, ".brand", "min-height"], [app, ".ghost", "min-height"], [site, ".site-nav a", "min-height"], [site, ".site-nav a", "min-width"], [site, ".snippet .copy", "height"]]) {
    const rule = new RegExp("(?:^|})" + sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\{([^}]*)\\}", "m").exec(css);
    assert.ok(rule, "a rule for " + sel);
    assert.match(rule[1], new RegExp("(?:^|;)" + prop + ":var\\(--tap\\)"), sel + " sets " + prop + " to the 44 px --tap");
  }
  assert.match(app, /\.t-where a\{padding:14px 0;margin:-14px 0;/, "the place link on the ticket is 44 px tall to tap");
  // Every sheet is a modal dialog with a name; Tab stays inside it and focus comes back when it closes.
  for (const f of ["public/index.html", ...PAGES.map(pageFile)]) {
    const html = readFileSync(join(root, f), "utf8");
    for (const [, a] of html.matchAll(/<div class="sheet"([^>]*)>/g)) assert.match(a, /role="dialog" aria-modal="true" aria-label(ledby)?="[^"]+"/, f + ": a sheet is a named modal dialog");
    for (const [, a] of html.matchAll(/<img\b([^>]*)>/g)) assert.match(a, /\salt="/, f + ": every image has alt text");
    for (const [, a, inner] of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) assert.ok(/aria-label="[^"]+"/.test(a) || untilStable(inner, /<[^>]+>/g, "").trim(), f + ": a button without a name");
    let last = 0;
    for (const [, l] of html.matchAll(/<h([1-4])[\s>]/g)) { assert.ok(!last || +l <= last + 1, f + ": heading h" + l + " follows h" + last); last = +l; }
  }
  assert.match(js, /document\.addEventListener\("keydown",e=>\{if\(e\.key!=="Tab"\)return;const s=\[\.\.\.document\.querySelectorAll\("\.sheet"\)\]\.find\(x=>!x\.hidden\)/, "Tab is kept inside an open sheet");
  assert.match(js, /new MutationObserver\([\s\S]*?lastOut\.focus\(\{preventScroll:true\}\)/, "focus returns when a sheet closes");
  assert.match(readFileSync(join(root, "public/site.js"), "utf8"), /Keep Tab inside the sheet while it is open/);
  // Motion: everything stops when the person asks for reduced motion.
  assert.match(app, /@media \(prefers-reduced-motion:reduce\)\{\s*\*,\*::before,\*::after\{animation:none!important;transition:none!important/);
  // Old zone names the browser still reports show today's city names.
  assert.match(js, /CITY=\{Calcutta:"Kolkata",Saigon:"Ho Chi Minh",Kiev:"Kyiv",Katmandu:"Kathmandu",Rangoon:"Yangon"\}/);
  // A web address in an older link without https:// still opens as a link on the ticket.
  assert.match(js, /function showView\(r,key,priv\)\{if\(r\.l&&!isHttp\(r\.l\)&&webish\(r\.l\)\)r=\{\.\.\.r,l:"https:\/\/"\+r\.l\};/);
});

/* ---------- brand, credit and security ---------- */

test("credit: Zoof04 Inc. on every page and in every place that names the maker", () => {
  const read = f => readFileSync(join(root, f), "utf8");
  assert.match(read("LICENSE"), /^Copyright \(c\) 2026 Zoof04 Inc\.$/m);
  assert.equal(JSON.parse(read("package.json")).author, "Zoof04 Inc. (https://zoof04.com)");
  for (const [f, w] of [["README.md", "© 2026 Zoof04 Inc."], ["README.md", "## Name and logo"], ["brand/BRAND.md", "## Name and logo"], ["brand/BRAND.md", "[Zoof04 Inc.](https://zoof04.com)"],
    ["docs/PRINCIPLES.md", "built and maintained by [Zoof04 Inc.]"], ["public/llms.txt", "Made by Zoof04 Inc."], ["public/press/index.html", "Belong to Zoof04 Inc. and are not covered by the MIT licence"]]) assert.ok(read(f).includes(w), f + " says: " + w);
  for (const f of ["public/index.html", ...[...PAGES, "404"].map(pageFile)]) {
    const html = read(f);
    assert.ok(html.includes('<meta name="author" content="Zoof04 Inc.">'), f + ": author meta");
    assert.ok(html.includes('A free tool by <a href="https://zoof04.com">Zoof04 Inc.</a> MIT licence.'), f + ": footer credit");
    assert.ok(html.includes("© 2026 Zoof04 Inc."), f + ": copyright line");
  }
  // No credit to a bare "zoof04" is left (git identity, e-mail addresses, URLs and released changelog entries aside).
  for (const f of repoFiles()) {
    if (/\.(png|ico|woff2)$/.test(f) || f.startsWith(join(root, "test")) || f.includes(join("docs", "v2", "reference")) || f.endsWith("CHANGELOG.md")) continue;
    const bare = readFileSync(f, "utf8").match(/(?:\bby (?:<a [^>]*>|\[)?|© |Copyright \(c\) \d{4} )zoof04\b(?! Inc\.)/i);
    assert.ok(!bare, f + " credits " + (bare && bare[0]) + " instead of Zoof04 Inc.");
  }
  // The 1.x tagline is gone; the 2.0 headline is the tagline everywhere.
  for (const f of repoFiles()) {
    if (/\.(png|ico|woff2)$/.test(f) || f.startsWith(join(root, "test")) || f.includes(join("docs", "v2")) || f.endsWith("CHANGELOG.md") || f.endsWith("BRAND.md")) continue;
    assert.doesNotMatch(readFileSync(f, "utf8"), /reminders, as a link/i, f + " still uses the 1.x tagline");
  }
});

test("security: a strict content security policy, HSTS and security.txt", () => {
  const headers = readFileSync(join(root, "public/_headers"), "utf8");
  const csp = /^\/\*\n(?:  .*\n)*?  Content-Security-Policy: (.+)$/m.exec(headers);
  assert.ok(csp, "every response carries a Content-Security-Policy");
  const dir = Object.fromEntries(csp[1].split(";").map(d => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  assert.deepEqual(dir["default-src"], ["'self'"]);
  for (const k of ["style-src", "font-src", "connect-src", "worker-src", "manifest-src"]) assert.deepEqual(dir[k], ["'self'"], k);
  assert.deepEqual(dir["object-src"], ["'none'"]); assert.deepEqual(dir["base-uri"], ["'none'"]); assert.deepEqual(dir["frame-ancestors"], ["'none'"]);
  assert.doesNotMatch(csp[1], /unsafe-inline|unsafe-eval|\*|https?:/, "no wildcards, no other hosts, no unsafe sources");
  // The one inline script on every page (the theme line) is allowed by its hash, and nothing else is inline.
  const hashes = dir["script-src"].filter(v => v.startsWith("'sha256-")).map(v => v.slice(8, -1));
  for (const f of ["public/index.html", ...[...PAGES, "404"].map(pageFile)]) {
    const html = readFileSync(join(root, f), "utf8");
    const inline = [...html.matchAll(/<script\s*>([\s\S]*?)<\/script\b[^>]*>/gi)].map(m => m[1]);
    assert.equal(inline.length, 1, f + ": one inline script");
    assert.ok(hashes.includes(createHash("sha256").update(inline[0]).digest("base64")), f + ": the inline script's hash is in script-src");
    assert.doesNotMatch(html, /\son[a-z]+="|\sstyle="|javascript:/i, f + ": no inline handlers, styles or javascript: links");
  }
  for (const f of readdirSync(join(root, "public")).filter(f => f.endsWith(".js"))) {
    let js = readFileSync(join(root, "public", f), "utf8");
    // The one exception: embedHTML() in the library writes a snippet for other sites' pages, sized with a style attribute.
    if (f === "remmynd.js") js = js.replace(/export function embedHTML\([\s\S]*?\n\}\n/, "");
    // And the launch kit's copy of the same for the launch countdown: text to copy, never put in the page.
    if (f === "launch.js") js = js.replace(/function launchSnippet\([\s\S]*?\n\}\n/, "");
    assert.doesNotMatch(js, /setAttribute\(\s*["']style|\sstyle=\\?["']|\beval\(|new Function\(/, "public/" + f + " writes nothing the policy would block");
  }
  assert.match(headers, /^  Strict-Transport-Security: max-age=31536000; includeSubDomains$/m);
  assert.match(headers, /^  X-Frame-Options: DENY$/m);
  const sec = readFileSync(join(root, "public/.well-known/security.txt"), "utf8");
  assert.match(sec, /^Contact: mailto:connect@zoof04\.com$/m);
  assert.match(sec, /^Canonical: https:\/\/remmynd\.space\/\.well-known\/security\.txt$/m);
  const expires = Date.parse(/^Expires: (\S+)$/m.exec(sec)[1]);
  assert.ok(expires > Date.now() && expires < Date.now() + 400 * 864e5, "security.txt expires within the next year, as RFC 9116 asks");
  assert.match(readFileSync(join(root, ".github/dependabot.yml"), "utf8"), /package-ecosystem: github-actions/);
});

test("brand images are the 2.0 set, at the sizes their files name", () => {
  const size = f => { const b = readFileSync(join(root, f)); assert.equal(b.toString("ascii", 1, 4), "PNG", f + " is a PNG"); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
  assert.deepEqual(size("public/og.png"), [1200, 630]);
  for (const f of readdirSync(join(root, "brand/social"))) { const m = /(\d+)x(\d+)\.png$/.exec(f); if (m) assert.deepEqual(size("brand/social/" + f), [+m[1], +m[2]], f); }
  const man = JSON.parse(readFileSync(join(root, "public/manifest.webmanifest"), "utf8"));
  assert.match(man.description, /^Reminders that make sure it happens\./);
  for (const s of man.screenshots) assert.deepEqual(size("public/" + s.src).join("x"), s.sizes, s.src);
});

test("pipelines: workflows pin their actions, keep tokens to themselves and declare permissions", () => {
  const dir = join(root, ".github/workflows");
  for (const f of readdirSync(dir).filter(f => /\.ya?ml$/.test(f))) {
    const y = readFileSync(join(dir, f), "utf8");
    assert.match(y, /^permissions:\n/m, f + " declares its permissions at the top");
    for (const [, ref, comment] of y.matchAll(/uses:\s*(\S+)(.*)$/gm)) {
      assert.match(ref, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, f + ": " + ref + " is pinned to a full commit, not a tag");
      assert.match(comment, /^\s+# v\d+(\.\d+)*$/, f + ": " + ref + " names its version in a comment, for Dependabot and readers");
    }
    for (const m of y.matchAll(/- uses: actions\/checkout@\S+.*\n((?:\s{8,}.*\n)*)/g)) assert.match(m[1], /persist-credentials: false/, f + ": checkout leaves no token in .git/config");
  }
  const ci = readFileSync(join(dir, "ci.yml"), "utf8");
  assert.match(ci, /^on:\n  push:\n    branches: \[main\]\n  pull_request:\n  merge_group:\n/m, "CI runs on pushes to main, pull requests and the merge queue");
  const live = readFileSync(join(dir, "live-check.yml"), "utf8");
  assert.match(live, /loads from another host/, "the live check fails if a page loads from another host");
  assert.match(live, /content-security-policy: default-src 'self'/, "the live check looks for the security policy header");
});

test("security: crafted input can't make the library or the page slow", () => {
  const fast = (label, fn) => { const t = performance.now(); fn(); const ms = performance.now() - t; assert.ok(ms < 250, label + " took " + ms.toFixed(0) + " ms"); };
  fast("decode with many r/-? parts", () => R.decode("r/-?".repeat(20000) + "\n"));
  fast("decode with many #", () => R.decode("#".repeat(50000)));
  fast("fromQuery with many #", () => R.fromQuery("#".repeat(50000) + "\n"));
  fast("createLink with a base of slashes", () => R.createLink({ title: "x", start: "2026-12-05T18:00Z" }, { base: "/".repeat(50000) + "x" }));
  fast("parse with invite and many spaces", () => R.parse("invite" + " ".repeat(50000) + "x", { now: new Date("2026-11-10T12:00:00Z"), timeZone: "UTC" }));
  // The same link reads back in every form.
  const link = R.createLink({ title: "Demo", start: "2026-12-05T18:00Z" }), payload = link.split("/r/")[1];
  for (const form of [link, link + "/", link + "?x=1", "r/" + payload, payload, "https://remmynd.space/#" + payload]) assert.equal(R.decode(form)?.title, "Demo", form);
  assert.equal(R.createLink({ title: "x", start: "2026-12-05T18:00Z" }, { base: "https://example.org//#y" }).split("/r/")[0], "https://example.org");
  // The page looks up named examples among its own keys only, so #constructor is just an unknown link.
  assert.match(readFileSync(join(root, "public/app.js"), "utf8"), /const PRESETS=new Map\(Object\.entries\(\{[\s\S]*?const preset=PRESETS\.get\(h\);if\(typeof preset==="function"\)return showView\(preset\(\),h,false\);/);
});

/* ---------- UX: remind after making, delete with undo, edit, night-time ---------- */

test("ux: Remind me right after making, delete with Undo, edit, and a sleep-safe offer", () => {
  const app = readFileSync(join(root, "public/app.js"), "utf8"), html = readFileSync(join(root, "public/index.html"), "utf8"), push = readFileSync(join(root, "public/push.js"), "utf8");
  // The ready screen leads with Remind me, then Share it; Edit goes back to the line.
  assert.match(html, /<div class="ready-do">\s*<button type="button" class="remind" id="f-remind">Remind me<\/button>[\s\S]*?id="f-edit">Edit this reminder<\/button>\s*<\/div>\s*<div class="label">Share it<\/div>/);
  // One tap: open the new reminder and press its own Remind me inside the same tap.
  assert.match(app, /F\.remind\.addEventListener\("click",\(\)=>\{const m=D\.made;if\(!m\)return;const u=new URL\(m\.link\);S\.back=true;history\.pushState\(null,"",u\.pathname\+u\.hash\);route\(\);const b=\$\("#remind"\);if\(b\)b\.click\(\);\}\);/);
  // Delete waits 5 seconds behind Undo; leaving the page finishes it; a held reminder's alerts are cancelled with it.
  assert.match(app, /function later\(key,run,undo,msg\)\{PEND\.set\(key,\{run,t:setTimeout\(\(\)=>\{PEND\.delete\(key\);run\(\);\},5000\)\}\);/);
  assert.match(app, /addEventListener\("pagehide",\(\)=>\{for\(const\[k,p\]of PEND\)/);
  assert.match(app, /const forgetRec=k=>\{if\(window\.remmyndDB\)window\.remmyndDB\.del\("reminders",k\)[^}]*\}\;?[^}]*window\.__rmPush\.cancel\(k\)/);
  assert.match(app, /L\.recs=L\.recs\.filter\(x=>!PEND\.has\("r:"\+x\.rkey\)\);L\.links=L\.links\.filter\(x=>!PEND\.has\("l:"\+x\.share\)\)/, "a pending delete stays out of the lists");
  assert.match(app, /id="s-remove">Remove this reminder<\/button>/, "a held reminder can be removed before it starts");
  assert.match(app, /"Removed\. Delete it from your calendar too\."/);
  assert.match(app, /e\.key==="Delete"\|\|e\.key==="Backspace"/, "the Delete key removes the row in focus");
  assert.match(app, /class="li-more" aria-label="Actions for '\+esc\(t\)\+'" aria-expanded="false"/, "every row has a visible actions button");
  // Edit: the made reminder's parts back in the line; making it again replaces the old link.
  assert.match(app, /D\.replace=link;/);
  assert.match(app, /keepLink\(D\.replace\|\|undefined\);D\.replace=null;/);
  // Night-time: offered only for a reminder at least 12 hours away, and off unless chosen.
  assert.match(app, /night=\(p\.h>=23\|\|p\.h<7\)&&start-Date\.now\(\)>=432e5;/);
  assert.match(app, /if\(o\.interactive&&S\.morning===null\)S\.morning=false;/);
  assert.doesNotMatch(app, /S\.morning=night/);
  // The chime plays once when a held reminder starts while the page is open.
  assert.match(app, /if\(S\.held&&was&&was!=="due"&&ph==="due"&&document\.visibilityState==="visible"\)\{chime\(\);/);
  // A test alert from the Notification row.
  assert.match(push, /id="n-test">Test<\/button>/);
  assert.match(push, /reg\.showNotification\(d\.r\.t, \{ body: "Test alert\. This is how remmynd will remind you\."/);
  // The badge maker lives on For hosts now, not in the app.
  assert.ok(!html.includes('id="badge"') && html.includes('href="/hosts#badge"'));
  assert.doesNotMatch(app, /snippet\(|SNIP/);
});

test("app: every element the app looks up by id is on the page", () => {
  // Removing markup without removing the code that uses it breaks the page at run time (setMode once did).
  const app = readFileSync(join(root, "public/app.js"), "utf8"), html = readFileSync(join(root, "public/index.html"), "utf8");
  const made = new Set([...app.matchAll(/id="([\w-]+)"/g)].map(m => m[1])); // ids the app writes into the page itself
  const missing = [...new Set([...app.matchAll(/\$\("#([\w-]+)"\)/g)].map(m => m[1]))].filter(id => !html.includes('id="' + id + '"') && !made.has(id));
  assert.deepEqual(missing, [], "app.js looks up ids that index.html doesn't have");
});

/* ---------- optional sign-in: passkeys, email codes, sync and email reminders ---------- */

// A test passkey: a real key pair and the bytes an authenticator would sign.
async function testPasskey(alg = "ES256") {
  const { webcrypto } = await import("node:crypto");
  const W = await import("../worker/webauthn.js");
  const pair = alg === "ES256" ? await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])
    : await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const spki = W.b64url(await webcrypto.subtle.exportKey("spki", pair.publicKey));
  const id = W.randomId(20);
  const cd = (type, challenge, origin) => W.b64url(new TextEncoder().encode(JSON.stringify({ type, challenge, origin, crossOrigin: false })));
  // DER-encode a raw ECDSA signature, the way authenticators send it.
  const der = raw => { const int = b => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; b = b.slice(i); if (b[0] & 0x80) b = Uint8Array.from([0, ...b]); return [0x02, b.length, ...b]; };
    const body = [...int(raw.slice(0, 32)), ...int(raw.slice(32))]; return Uint8Array.from([0x30, body.length, ...body]); };
  async function assertion(challenge, { origin = "https://remmynd.space", rpId = "remmynd.space", counter = 1, flags = 0x05 } = {}) {
    const rpHash = new Uint8Array(await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(rpId)));
    const auth = Uint8Array.from([...rpHash, flags, (counter >>> 24) & 255, (counter >>> 16) & 255, (counter >>> 8) & 255, counter & 255]);
    const clientDataJSON = cd("webauthn.get", challenge, origin);
    const cdHash = new Uint8Array(await webcrypto.subtle.digest("SHA-256", W.fromB64url(clientDataJSON)));
    const signed = Uint8Array.from([...auth, ...cdHash]);
    let sig = new Uint8Array(await webcrypto.subtle.sign(alg === "ES256" ? { name: "ECDSA", hash: "SHA-256" } : { name: "Ed25519" }, pair.privateKey, signed));
    if (alg === "ES256") sig = der(sig);
    return { id, clientDataJSON, authenticatorData: W.b64url(auth), signature: W.b64url(sig) };
  }
  const registration = (challenge, origin = "https://remmynd.space") => ({ id, clientDataJSON: cd("webauthn.create", challenge, origin), publicKey: spki, alg: alg === "ES256" ? -7 : -8 });
  return { id, spki, alg: alg === "ES256" ? -7 : -8, assertion, registration };
}

test("passkeys: registration and sign-in are checked with real signatures", async () => {
  const W = await import("../worker/webauthn.js");
  for (const alg of ["ES256", "EdDSA"]) {
    const k = await testPasskey(alg), origin = "https://remmynd.space";
    const reg = await W.verifyRegistration(k.registration("c1"), { challenge: "c1", origin });
    assert.deepEqual(reg, { id: k.id, publicKey: k.spki, alg: k.alg });
    await assert.rejects(W.verifyRegistration(k.registration("c1", "https://evil.example"), { challenge: "c1", origin }), /origin/);
    await assert.rejects(W.verifyRegistration(k.registration("other"), { challenge: "c1", origin }), /challenge/);
    const ok = { challenge: "c2", origin, rpId: "remmynd.space", publicKey: k.spki, alg: k.alg };
    assert.equal(await W.verifyAssertion(await k.assertion("c2", { counter: 7 }), ok), 7, alg + " signs in");
    await assert.rejects(W.verifyAssertion(await k.assertion("c2"), { ...ok, challenge: "c3" }), /challenge/);
    await assert.rejects(W.verifyAssertion(await k.assertion("c2", { origin: "https://remmynd.space.evil.example" }), ok), /origin/);
    await assert.rejects(W.verifyAssertion(await k.assertion("c2", { rpId: "evil.example" }), ok), /relying party/);
    await assert.rejects(W.verifyAssertion(await k.assertion("c2", { flags: 0x04 }), ok), /present/);
    await assert.rejects(W.verifyAssertion(await k.assertion("c2", { counter: 3 }), { ...ok, signCount: 5 }), /counter/);
    const other = await testPasskey(alg);
    await assert.rejects(W.verifyAssertion(await other.assertion("c2"), ok), /signature/, "another key's signature fails");
  }
});

// The account store, in memory, with the same methods and rules as the D1 one.
function memoryStore() {
  const t = { users: new Map(), passkeys: new Map(), sessions: new Map(), codes: new Map(), challenges: new Map(), items: new Map(), mails: new Map(), sends: new Map(), pro: new Map(), hosts: new Map(), launches: new Map() };
  const ik = (u, k, key) => u + "|" + k + "|" + key;
  return { t,
    ready: async () => {},
    userByEmail: async e => [...t.users.values()].find(u => u.email === e) || null,
    userById: async id => t.users.get(id) || null,
    createUser: async u => { t.users.set(u.id, { ...u, email_alerts: 1 }); },
    setEmailAlerts: async (id, on) => { const u = t.users.get(id); if (u) u.email_alerts = on ? 1 : 0; },
    stopEmails: async (id, token) => { const u = t.users.get(id); if (u && u.stop_token === token) u.email_alerts = 0; },
    deleteUser: async id => { for (const k of ["passkeys", "sessions", "mails"]) for (const [x, v] of t[k]) if (v.user_id === id) t[k].delete(x); for (const [x, v] of t.items) if (v.user_id === id) t.items.delete(x); for (const [x, v] of t.pro) if (v.user_id === id) t.pro.delete(x); t.users.delete(id); },
    hostOf: async id => t.hosts.get(id) ? { ...t.hosts.get(id) } : null,
    brandOf: async id => (t.brand || new Map()).get(id) || "",
    wordsOf: async ids => new Map([...(t.words || new Map())].filter(([k]) => ids.includes(k))),
    putWords: async (id, w) => { (t.words ||= new Map()); w ? t.words.set(id, w) : t.words.delete(id); },
    holdersOf: async id => [...new Set([...(t.pingLaunch || new Map())].filter(([pid, l]) => l === id && t.pings && t.pings.get(pid)).map(([pid]) => t.pings.get(pid).endpoint))],
    sentOf: async ids => [...(t.sent || new Map()).values()].filter(r => ids.includes(r.launch)).map(r => ({ ...r })),
    markSent: async r => { (t.sent ||= new Map()).set(r.launch + "|" + r.kind, { start: 0, text: "", reached: 0, ...r }); },
    launchesSoon: async (now, until) => [...t.launches.values()].filter(l => l.start > now && l.start <= until).map(l => ({ ...l, handle: t.hosts.get(l.user_id).handle, name: t.hosts.get(l.user_id).name })),
    putBrand: async (id, c) => { (t.brand ||= new Map()); c ? t.brand.set(id, c) : t.brand.delete(id); },
    launchHolders: async id => [...(t.pingLaunch || new Map()).values()].filter(l => l === id).length,
    addLaunchDay: async (id, day, field) => { const k = id + "|" + day, r = (t.launchDays ||= new Map()).get(k) || { launch: id, day, alerts: 0, gos: 0 }; r[field === "gos" ? "gos" : "alerts"]++; t.launchDays.set(k, r); },
    launchDays: async (ids, since) => [...(t.launchDays || new Map()).values()].filter(r => ids.includes(r.launch) && r.day >= since).map(r => ({ ...r })),
    hostByHandle: async h => { const r = [...t.hosts.values()].find(x => x.handle === h); return r ? { ...r } : null; },
    putHost: async h => { if ([...t.hosts.values()].some(x => x.handle === h.handle && x.user_id !== h.user_id)) throw new Error("UNIQUE"); t.hosts.set(h.user_id, { ...h }); },
    launchesOf: async id => [...t.launches.values()].filter(l => l.user_id === id).sort((a, b) => a.start - b.start).map(l => ({ ...l })),
    putLaunch: async l => { t.launches.set(l.id, { ...l, count: l.count ? 1 : 0 }); },
    deleteLaunch: async (u, id) => { const l = t.launches.get(id); if (l && l.user_id === u) t.launches.delete(id); },
    launchesByIds: async ids => [...t.launches.values()].filter(l => ids.includes(l.id)).map(l => ({ ...l, handle: t.hosts.get(l.user_id).handle, name: t.hosts.get(l.user_id).name })),
    goneByIds: async ids => [...(t.gone || new Map()).values()].filter(g => ids.includes(g.id)),
    goneOf: async id => [...(t.gone || new Map()).values()].filter(g => g.user_id === id),
    putGone: async g => { (t.gone ||= new Map()).set(g.id, { ...g }); },
    wakeLaunch: async (id, now) => { for (const [pid, l] of (t.pingLaunch || new Map())) if (l === id && t.pings && t.pings.get(pid)) t.pings.get(pid).at = now; },
    itemsForLaunch: async id => [...t.items.values()].filter(x => x.kind === "reminder" && !x.deleted && (x.data || "").includes('"launch":"' + id + '"')).map(x => ({ user_id: x.user_id, key: x.key, data: x.data })),
    putFollow: async f => { (t.follows ||= new Map()).set(f.host_id + "|" + f.who, { ...f, email: f.email ? 1 : 0 }); },
    deleteFollow: async (h, who) => { (t.follows ||= new Map()).delete(h + "|" + who); },
    followersOf: async h => [...(t.follows || new Map()).values()].filter(f => f.host_id === h),
    followCount: async h => [...(t.follows || new Map()).values()].filter(f => f.host_id === h).length,
    followsBy: async (e, u) => [...(t.follows || new Map()).values()].filter(f => (e && f.endpoint === e) || (u && f.user_id === u)),
    setFollowEmail: async (h, u, on) => { const f = (t.follows || new Map()).get(h + "|u:" + u); if (f) f.email = on ? 1 : 0; },
    addFollowMsgs: async rows => { for (const m of rows) { (t.followMsgs ||= new Map()).set(m.id, { ...m }); (t.pings ||= new Map()).set(m.id, { endpoint: m.endpoint, at: m.at }); } },
    takeInbox: async (e, since) => { const r = [...(t.followMsgs || new Map()).values()].filter(m => m.endpoint === e && m.at > since); for (const m of r) t.followMsgs.delete(m.id); return r; },
    addFollowMails: async rows => { for (const m of rows) (t.followMails ||= new Map()).set(m.id, { ...m }); },
    dueFollowMails: async (now, limit) => [...(t.followMails || new Map()).values()].filter(m => m.at <= now).slice(0, limit),
    deleteFollowMail: async id => { (t.followMails || new Map()).delete(id); },
    liveDue: async now => [...t.launches.values()].filter(l => l.start <= now && l.start > now - 15 * 60e3 && !(t.live || new Set()).has(l.id)).map(l => ({ ...l, handle: t.hosts.get(l.user_id).handle, name: t.hosts.get(l.user_id).name })),
    markLive: async id => { (t.live ||= new Set()).add(id); },
    cleanFollow: async () => {},
    proOf: async id => [...t.pro.values()].filter(r => r.user_id === id).map(r => ({ ...r })),
    proByRef: async (source, ref) => { const r = t.pro.get(source + "|" + ref); return r ? { ...r } : null; },
    putPro: async p => { t.pro.set(p.source + "|" + p.ref, { source: p.source, ref: p.ref, user_id: p.userId, product: p.product, until: p.until, trial: p.trial ? 1 : 0, renews: p.renews ? 1 : 0, env: p.env || "", updated: p.updated, moved: p.moved || 0, voided: p.voided || 0 }); },
    passkeysOf: async id => [...t.passkeys.values()].filter(p => p.user_id === id).map(p => ({ id: p.id, name: p.name, created: p.created, last_used: p.last_used })),
    passkey: async id => t.passkeys.get(id) || null,
    addPasskey: async p => { t.passkeys.set(p.id, { id: p.id, user_id: p.userId, public_key: p.publicKey, alg: p.alg, sign_count: 0, name: p.name, created: p.created, last_used: null }); },
    usePasskey: async (id, count, now) => { const p = t.passkeys.get(id); p.sign_count = count; p.last_used = now; },
    deletePasskey: async (userId, id) => { const p = t.passkeys.get(id); if (p && p.user_id === userId) t.passkeys.delete(id); },
    createSession: async s => { t.sessions.set(s.hash, { token_hash: s.hash, user_id: s.userId, created: s.created, expires: s.expires }); },
    session: async h => t.sessions.get(h) || null,
    extendSession: async (h, expires) => { const s = t.sessions.get(h); if (s) s.expires = expires; },
    deleteSession: async h => { t.sessions.delete(h); },
    code: async e => t.codes.get(e) || null,
    putCode: async c => { t.codes.set(c.email, { ...c, tries: 0 }); },
    tryCode: async e => { const c = t.codes.get(e); if (c) c.tries++; },
    deleteCode: async e => { t.codes.delete(e); },
    countSend: async hour => { t.sends.set(hour, (t.sends.get(hour) || 0) + 1); return t.sends.get(hour); },
    putChallenge: async c => { t.challenges.set(c.id, { id: c.id, challenge: c.challenge, user_id: c.userId || null, kind: c.kind, expires: c.expires }); },
    takeChallenge: async id => { const c = t.challenges.get(id) || null; t.challenges.delete(id); return c; },
    items: async (u, since) => [...t.items.values()].filter(x => x.user_id === u && x.updated > since).sort((a, b) => a.updated - b.updated),
    itemUpdated: async (u, k, key) => t.items.get(ik(u, k, key))?.updated || 0,
    countItems: async u => [...t.items.values()].filter(x => x.user_id === u && !x.deleted).length,
    putItems: async (u, list) => { for (const x of list) { const old = t.items.get(ik(u, x.kind, x.key)); if (!old || x.updated >= old.updated) t.items.set(ik(u, x.kind, x.key), { user_id: u, kind: x.kind, key: x.key, data: x.data, updated: x.updated, deleted: x.deleted ? 1 : 0 }); } },
    reminders: async u => [...t.items.values()].filter(x => x.user_id === u && x.kind === "reminder" && !x.deleted).map(x => ({ key: x.key, data: x.data })),
    setMails: async (u, key, list) => { for (const [id, m] of t.mails) if (m.user_id === u && m.key === key) t.mails.delete(id); for (const m of list) t.mails.set(m.id, { ...m, user_id: u, key }); },
    clearMails: async u => { for (const [id, m] of t.mails) if (m.user_id === u) t.mails.delete(id); },
    dueMails: async now => [...t.mails.values()].filter(m => m.at <= now).sort((a, b) => a.at - b.at).map(m => { const u = t.users.get(m.user_id), i = t.items.get(ik(m.user_id, "reminder", m.key));
      return { id: m.id, kind: m.kind, at: m.at, data: i && !i.deleted ? i.data : null, email: u.email, email_alerts: u.email_alerts, user_id: u.id, stop_token: u.stop_token }; }),
    deleteMail: async id => { t.mails.delete(id); },
    cleanup: async () => {},
  };
}

test("account: sign in with an emailed code, a passkey, sync, email reminders and delete", async () => {
  const A = await import("../worker/account.js");
  const store = memoryStore(), sent = [];
  let now = Date.parse("2026-11-20T08:00:00Z");
  const mailer = async msg => { sent.push(msg); return 200; };
  const base = "https://remmynd.space";
  let jar = "", devEnv = {};
  const call = async (path, body, { origin = base, method = body === undefined ? "GET" : "POST", host = base, ctype = "application/json", mail = mailer, cookie = jar } = {}) => {
    const headers = { "content-type": ctype };
    if (origin) headers.origin = origin;
    if (cookie) headers.cookie = cookie;
    const req = new Request(host + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const res = await A.handleAccount(req, devEnv, new URL(req.url), null, { store, mailer: mail, now });
    const sc = res.headers.get("set-cookie");
    return { status: res.status, body: await res.json().catch(() => null), cookie: sc };
  };

  // Changes need POST, JSON and this site's origin.
  assert.equal((await call("/api/auth/email/start", { email: "a@b.co" }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await call("/api/auth/email/start", { email: "a@b.co" }, { origin: null })).status, 403);
  assert.equal((await call("/api/auth/email/start", { email: "a@b.co" }, { ctype: "text/plain" })).status, 415);
  assert.equal((await call("/api/auth/signout", undefined, { method: "GET" })).status, 405);
  assert.equal((await call("/api/sync", { since: 0, items: [] })).status, 401, "sync needs a signed-in account");
  assert.deepEqual((await call("/api/me")).body, { signedIn: false });

  // Email code: sent through the mailer; no mailer on the live site is an error; on localhost the code comes back for testing.
  assert.equal((await call("/api/auth/email/start", { email: "Person@Example.com" }, { mail: null })).status, 503);
  assert.equal((await call("/api/auth/email/start", { email: "dev@example.com" }, { host: "http://localhost:8787", origin: "http://localhost:8787", mail: null })).status, 503, "localhost alone never shows the code");
  devEnv = { DEV_SHOW_CODE: "1" };
  assert.match((await call("/api/auth/email/start", { email: "dev@example.com" }, { mail: null })).body.devCode, /^\d{6}$/, "DEV_SHOW_CODE=1 with no email key shows the code, for local tests");
  assert.equal((await call("/api/auth/email/start", { email: "dev2@example.com" })).body.devCode, undefined, "never when email is set up");
  devEnv = {};
  sent.length = 0;
  assert.equal((await call("/api/auth/email/start", { email: "not an email" })).status, 400);
  assert.equal((await call("/api/auth/email/start", { email: "Person@Example.com" })).status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "person@example.com");
  const code = /Your remmynd code: (\d{6})/.exec(sent[0].subject)[1];
  assert.ok(sent[0].text.includes(code.slice(0, 3) + " " + code.slice(3)));
  assert.equal((await call("/api/auth/email/start", { email: "person@example.com" })).status, 429, "one code a minute");
  const wrong = code === "000000" ? "111111" : "000000";
  assert.equal((await call("/api/auth/email/verify", { email: "person@example.com", code: wrong })).status, 400);
  const signin = await call("/api/auth/email/verify", { email: "person@example.com", code });
  assert.equal(signin.status, 200);
  assert.equal(signin.body.isNew, true);
  assert.match(signin.cookie, /^rm_s=[A-Za-z0-9_-]{40,}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=15552000; Secure$/);
  assert.equal((await call("/api/auth/email/verify", { email: "person@example.com", code })).status, 400, "a code works once");
  jar = signin.cookie.split(";")[0];
  assert.deepEqual((await call("/api/me")).body, { signedIn: true, email: "person@example.com", emailAlerts: true, passkeys: [] });

  // App Review's demo account: no email is sent, its fixed code works more than once, wrong codes lock it after 5,
  // and with the secrets unset there's no such account.
  devEnv = { REVIEW_EMAIL: "Review@remmynd.space", REVIEW_CODE: "246810" };
  sent.length = 0;
  assert.equal((await call("/api/auth/email/start", { email: "review@remmynd.space" })).status, 200);
  assert.equal(sent.length, 0, "nothing is emailed to the demo account");
  assert.equal((await call("/api/auth/email/verify", { email: "review@remmynd.space", code: "246810" })).status, 200);
  assert.equal((await call("/api/auth/email/verify", { email: "review@remmynd.space", code: "246810" })).status, 200, "the same code again");
  assert.equal((await call("/api/auth/email/verify", { email: "someone@else.com", code: "246810" })).status, 400, "only for that email");
  for (let i = 0; i < 5; i++) assert.equal((await call("/api/auth/email/verify", { email: "review@remmynd.space", code: "111111" })).status, 400);
  assert.equal((await call("/api/auth/email/verify", { email: "review@remmynd.space", code: "246810" })).status, 429, "locked after 5 wrong tries");
  devEnv = { REVIEW_EMAIL: "other@remmynd.space" };
  assert.equal(A.isReviewer(devEnv, "other@remmynd.space"), false, "no code, no demo account");
  devEnv = {};
  // Leave the store as the rest of this test expects: only person@example.com's account.
  for (const [id, u] of [...store.t.users]) if (u.email === "review@remmynd.space") { store.t.users.delete(id); for (const [k, x] of [...store.t.sessions]) if (x.user_id === id) store.t.sessions.delete(k); }
  store.t.codes.delete("review@remmynd.space");

  // Add a passkey, then sign in with it.
  const k = await testPasskey("ES256");
  const ro = await call("/api/passkeys/options", {});
  assert.equal(ro.body.publicKey.rp.id, "remmynd.space");
  assert.equal(ro.body.publicKey.authenticatorSelection.residentKey, "required");
  const added = await call("/api/passkeys/add", { challengeId: ro.body.challengeId, ...k.registration(ro.body.publicKey.challenge), name: "iPhone" });
  assert.equal(added.status, 200);
  assert.deepEqual(added.body.passkeys.map(p => p.name), ["iPhone"]);
  assert.equal((await call("/api/passkeys/add", { challengeId: ro.body.challengeId, ...k.registration(ro.body.publicKey.challenge) })).status, 400, "a challenge works once");
  const lo = await call("/api/auth/passkey/options", {}, { cookie: "" });
  const pk = await call("/api/auth/passkey/verify", { challengeId: lo.body.challengeId, ...(await k.assertion(lo.body.publicKey.challenge, { counter: 1 })) }, { cookie: "" });
  assert.equal(pk.status, 200);
  assert.match(pk.cookie, /^rm_s=/);
  const lo2 = await call("/api/auth/passkey/options", {}, { cookie: "" });
  const forged = await testPasskey("ES256");
  assert.equal((await call("/api/auth/passkey/verify", { challengeId: lo2.body.challengeId, ...(await forged.assertion(lo2.body.publicKey.challenge)), id: k.id }, { cookie: "" })).status, 400, "another key can't use this passkey's id");

  // Sync: newest wins, private links never stored, and held reminders get emails.
  const start = now + 3 * 3600e3, share = base + "/r/abc";
  const rec = { rkey: "k1", title: "Demo day", start, dur: 60, place: "Room 4", share, state: "held", tz: "Asia/Kolkata" };
  let s1 = await call("/api/sync", { since: 0, items: [
    { kind: "reminder", key: "k1", data: rec, updated: now },
    { kind: "link", key: base + "/#private", data: { share: base + "/#private", title: "Secret" }, updated: now },
    { kind: "link", key: share, data: { share, title: "Demo day" }, updated: now },
  ] });
  assert.equal(s1.status, 200);
  assert.deepEqual(s1.body.items.map(i => i.kind + ":" + i.key).sort(), ["link:" + share, "reminder:k1"], "the private link isn't stored");
  assert.ok(![...store.t.items.values()].some(i => /#private|Secret/.test(i.key + i.data)));
  assert.deepEqual([...store.t.mails.values()].map(m => m.kind + "@" + (m.at - start) / 60e3).sort(), ["before@-60", "start@0"]);
  await call("/api/sync", { since: 0, items: [{ kind: "reminder", key: "k1", data: { ...rec, title: "Old" }, updated: now - 1000 }] });
  assert.equal(JSON.parse(store.t.items.get(store.t.items.keys().next().value).data).title, "Demo day", "an older change doesn't win");
  const since = s1.body.now;

  // Emails: sent when due, with a stop link and only links to this site; a failure is retried.
  now = start - 3600e3;
  let fail = true;
  await A.sendDueMails({}, now, { store, origin: base, mailer: async m => { if (fail) return 500; sent.push(m); return 200; } });
  assert.equal(store.t.mails.size, 2, "a failed send stays for the next minute");
  fail = false;
  const r1 = await A.sendDueMails({}, now, { store, origin: base, mailer: async m => { sent.push(m); return 200; } });
  assert.equal(r1.sent, 1);
  const mail = sent.at(-1);
  assert.equal(mail.subject, "In 1 hour: Demo day");
  assert.equal(mail.to, "person@example.com");
  assert.match(mail.headers["List-Unsubscribe"], /^<https:\/\/remmynd\.space\/api\/mail\/stop\?u=[\w-]+&t=[\w-]+>$/);
  assert.equal(mail.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.ok(mail.html.includes('href="' + share + '"') && mail.text.includes("Open it: " + share));
  const evil = A.reminderMail({ ...rec, share: "https://evil.example/x", title: "<b>x</b>" }, "start", base + "/stop", base);
  assert.ok(!evil.html.includes("evil.example") && !evil.text.includes("evil.example") && evil.html.includes("&lt;b&gt;x&lt;/b&gt;"), "links elsewhere are dropped and titles escaped");

  // Done or deleted: the rest of the emails are cancelled. (A tie goes to the change that arrives last.)
  now += 1000;
  await call("/api/sync", { since, items: [{ kind: "reminder", key: "k1", data: { ...rec, state: "kept" }, updated: now }] });
  assert.equal(store.t.mails.size, 0);
  now += 1000;
  await call("/api/sync", { since, items: [{ kind: "reminder", key: "k1", data: rec, updated: now }] });
  assert.equal(store.t.mails.size, 1, "held again: the start email is back");
  now += 1000;
  const del = await call("/api/sync", { since, items: [{ kind: "reminder", key: "k1", deleted: true, updated: now }] });
  assert.ok(del.body.items.some(i => i.key === "k1" && i.deleted));
  assert.equal(store.t.mails.size, 0);

  // Email reminders off and on; the stop link turns them off without signing in.
  now += 1000;
  await call("/api/sync", { since, items: [{ kind: "reminder", key: "k2", data: { ...rec, rkey: "k2", start: now + 7200e3 }, updated: now }] });
  assert.equal(store.t.mails.size, 2);
  assert.equal((await call("/api/account/settings", { emailAlerts: false })).body.emailAlerts, false);
  assert.equal(store.t.mails.size, 0);
  assert.equal((await call("/api/account/settings", { emailAlerts: true })).body.emailAlerts, true);
  assert.equal(store.t.mails.size, 2, "turning emails back on schedules them again");
  const user = [...store.t.users.values()][0];
  const stop = await A.handleAccount(new Request(base + "/api/mail/stop?u=" + user.id + "&t=" + user.stop_token), {}, new URL(base + "/api/mail/stop?u=" + user.id + "&t=" + user.stop_token), null, { store, now });
  assert.match(await stop.text(), /Email reminders are off/);
  assert.equal(user.email_alerts, 0);

  // Sign out ends this session; deleting the account deletes everything.
  const out = await call("/api/auth/signout", {});
  assert.match(out.cookie, /^rm_s=; .*Max-Age=0/);
  assert.equal((await call("/api/sync", { since: 0, items: [] })).status, 401);
  jar = pk.cookie.split(";")[0];
  assert.equal((await call("/api/account/delete", {})).status, 200);
  for (const k of ["users", "passkeys", "sessions", "items", "mails"]) assert.equal(store.t[k].size, 0, k + " are deleted with the account");
});

test("account: the app loads sign-in only when needed and keeps private links on the device", () => {
  const app = readFileSync(join(root, "public/app.js"), "utf8"), acct = readFileSync(join(root, "public/account.js"), "utf8"), html = readFileSync(join(root, "public/index.html"), "utf8");
  assert.match(app, /import\("\/account\.js"\)\.then\(m=>m\.open\(\)\)/, "the sign-in sheet loads when asked for");
  assert.match(app, /if\(localStorage\.getItem\("rm:acct"\)==="1"\)import\("\/account\.js"\)\.then\(m=>m\.boot\(\)\)/, "and on signed-in devices, to sync");
  assert.ok(html.includes('<button type="button" class="btn" id="acct-btn">Sign in to sync and get email</button>'));
  assert.ok(app.includes("Private links stay on this device, so they aren't emailed"));
  assert.match(acct, /const isPrivate = share => String\(share \|\| ""\)\.includes\("\/#"\);/);
  assert.match(acct, /for \(const r of recs\) if \(!isPrivate\(r\.share\)\)/);
  assert.match(acct, /for \(const l of links\) if \(!isPrivate\(l\.share\)\)/);
  assert.match(acct, /PublicKeyCredential/);
  assert.doesNotMatch(readFileSync(join(root, "public/account.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""), /#[0-9a-f]{3,8}\b|rgba?\(/i, "account.css uses token names, not raw colours");
  // The first visit doesn't download any of it.
  assert.ok(!firstVisit({ cache: true }).some(f => /^account\./.test(f)));
  // Layout: the sheet's content box carries the spacing, and small buttons (Remove) keep their size
  // instead of the general ".sheet .btn" full width; the toast sizes to its text, not half the screen.
  const ac = readFileSync(join(root, "public/account.css"), "utf8"), appCss = readFileSync(join(root, "public/app.css"), "utf8");
  assert.match(ac, /#ac-body\{display:grid;gap:14px\}/);
  assert.match(ac, /\.ac-key \.btn\{width:auto;flex:none;/);
  assert.match(ac, /\.ac-card \.btn\{margin:0\}/);
  assert.match(appCss, /\.toast\{[^}]*transform:translate\(-50%,16px\);width:max-content;/);
});

test("short call: a bare length in the line, and the 2, 5, 8 and 10 minute chips for a call (Phase 1)", () => {
  const app = readFileSync(join(root, "public/app.js"), "utf8"), html = readFileSync(join(root, "public/index.html"), "utf8"), css = readFileSync(join(root, "public/app.css"), "utf8");
  // The row, hidden until the line is a call; four lengths, each a pressed state, in a named group.
  assert.ok(html.includes('<div class="lens" id="lens" role="group" aria-labelledby="len-l" hidden><span class="label" id="len-l">Short call</span>'));
  assert.deepEqual([...html.matchAll(/class="len" data-min="(\d+)" aria-pressed="false">(\d+ min)</g)].map(m => [m[1], m[2]]), [["2", "2 min"], ["5", "5 min"], ["8", "8 min"], ["10", "10 min"]]);
  assert.match(css, /\.len\{min-height:var\(--tap\);/, "44 px to tap");
  assert.match(css, /\.len\[aria-pressed="true"\]\{background:var\(--ink\);color:var\(--paper\)/, "the pressed one is the length");
  assert.doesNotMatch(app + html, /guilt|shame|too long/i, "the lengths are an offer, not a lecture");
  // When it shows: a meeting link, or a line that reads like a call.
  const line = p => app.split("\n").find(l => l.startsWith(p));
  const CALL_HOST = new Function(line("const CALL_HOST=") + "; return CALL_HOST;")();
  const callish = new Function("CALL_HOST", line("const callish=") + "; return callish;")(CALL_HOST);
  for (const l of ["https://meet.google.com/abc-defg-hij", "https://zoom.us/j/123", "https://teams.microsoft.com/l/meetup-join/x", "https://us02web.zoom.us/j/9", "https://whereby.com/room", "https://meet.jit.si/Room", "https://discord.gg/abc"])
    assert.equal(callish({ title: "Chat", place: l }), true, l);
  for (const t of ["Call with Sam", "Sync", "Standup", "Stand-up", "Catch up", "Check-in", "1:1 with Ana", "Intro call", "Interview"]) assert.equal(callish({ title: t, place: "" }), true, t);
  for (const [t, p] of [["Demo day", "https://lu.ma/demo"], ["Dentist", ""], ["Rent due", ""], ["Call Mum", "Blue Tokai"]]) assert.equal(callish({ title: t, place: p }), t === "Call Mum", t);
  // A tap sets the length, a second tap clears it, and the pressed chip is the length the line has.
  assert.ok(app.includes('LEN.el.addEventListener("click",e=>{const b=e.target.closest(".len");if(!b)return;const n=+b.dataset.min;if(D.set.dur===n)delete D.set.dur;else D.set.dur=n;renderDraft();});'));
  assert.ok(app.includes('LEN.el.hidden=!callish(d);LEN.el.querySelectorAll(".len[data-min]").forEach(b=>b.setAttribute("aria-pressed",String(+b.dataset.min===d.dur)));'));
  // Make it a video call: a plain link to remmynd Calls, shown with a time and no place, carrying title, time, length and the way back.
  assert.ok(html.includes('<a class="len call" id="len-call" href="https://calls.remmynd.space/new" hidden>Make it a video call</a>'));
  assert.ok(app.includes('const CALLS="https://calls.remmynd.space";'));
  assert.ok(app.includes('LEN.call.hidden=!(CALLS&&d.start&&!d.place);if(!LEN.call.hidden)LEN.call.href=CALLS+"/new?"+new URLSearchParams({t:d.title||"Call",at:d.start.toISOString(),d:String([2,5,8,10].includes(d.dur)?d.dur:5),back:"remmynd"});'));
  assert.doesNotMatch(app, /fetch\(CALLS|fetch\("https:\/\/calls/, "a link, never a request to another host");
  // The check-in comes when the call ends: push.js plans it at start plus the length.
  assert.match(readFileSync(join(root, "public/push.js"), "utf8"), /at: start \+ \(d\.r\.d \|\| 30\) \* 60e3, kind: "check"/);
  const r = R.parse("Call with Sam Tue 4pm 5 min https://meet.google.com/abc-defg-hij", { now: new Date("2026-11-11T04:30:00Z"), timeZone: "Asia/Kolkata" });
  assert.deepEqual([r.title, r.dur, r.place], ["Call with Sam", 5, "https://meet.google.com/abc-defg-hij"]);
  assert.equal(R.decode(R.createLink({ title: r.title, start: r.start, durationMinutes: r.dur, location: r.place })).durationMinutes, 5, "the length travels in the link");
});

test("calendar import: an .ics file read on the device, its upcoming events held as private reminders (Phase 1)", async () => {
  const src = readFileSync(join(root, "public/calimport.js"), "utf8"), css = readFileSync(join(root, "public/calimport.css"), "utf8");
  const app = readFileSync(join(root, "public/app.js"), "utf8"), html = readFileSync(join(root, "public/index.html"), "utf8");
  // Loaded only when a file arrives. It never makes a request, and its styles use token names only.
  assert.ok(!firstVisit({ cache: true }).some(f => /^calimport\./.test(f)), "the first visit doesn't download it");
  assert.doesNotMatch(src, /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|navigator\.share/);
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ""), /#[0-9a-f]{3,8}\b|rgba?\(/i, "calimport.css uses token names");
  // Three ways in: the menu, Search and commands, and a drop anywhere on the page. Only calendar files count.
  assert.ok(html.includes('<button type="button" class="btn" id="import-btn">Import a calendar file</button><input type="file" id="import-in" accept=".ics,text/calendar" multiple hidden aria-label="Calendar file">'));
  assert.ok(readFileSync(join(root, "public/palette.js"), "utf8").includes('if (a.importCal) add("Do", "Import a calendar file", a.importCal, "", "ics calendar events meetings");'));
  assert.ok(app.includes("importCal:()=>impBtn.click()"));
  const line = p => app.split("\n").find(l => l.startsWith(p));
  const ICS_FILE = new Function(line("const ICS_FILE=") + "; return ICS_FILE;")();
  assert.deepEqual([{ name: "work.ics", type: "" }, { name: "x", type: "text/calendar" }, { name: "photo.png", type: "image/png" }, null].map(ICS_FILE), [true, true, false, false]);
  assert.ok(app.includes('fs=all.filter(ICS_FILE)') && app.includes('if(!fs.length)return;e.preventDefault();openImport(fs,C.input);});'), "a calendar file dropped on the page is imported");
  // Holding: a private link made with the library, the reminder and the link kept on the device, and the same alerts as Remind me.
  assert.match(app, /share=R\.createLink\(ev,\{base:BASE,private:true\}\)/);
  assert.match(app, /DB\.put\("reminders",\{rkey,title:ev\.title,start:ev\.start\.getTime\(\),dur:x\.dur\|\|60,place:ev\.location,host:"",z:TZ,share,state:"held",nudge:false/);
  assert.match(app, /window\.__rmPush\.remind\(\{el:null,r,key:null,rkey,first:ev\.start\.getTime\(\),z:TZ,start:ev\.start,share,morningAt:null\},false\)/);
  assert.ok(app.includes('if(have&&have.state!=="dropped")return"have";'), "an event already held isn't held twice");

  // The reader. Wednesday 11 November 2026, 10:00 in Kolkata.
  const M = await import("../public/calimport.js");
  const now = new Date("2026-11-11T04:30:00Z").getTime(), timeZone = "Asia/Kolkata";
  const at = (d, h, mi = 0, mo = 11, y = 2026) => R.zonedTime(y, mo, d, h, mi, timeZone).toISOString();
  const ics = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//EN",
    "BEGIN:VTIMEZONE", "TZID:Asia/Kolkata", "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0530", "TZOFFSETTO:+0530", "END:STANDARD", "END:VTIMEZONE",
    // A meeting with a Google Meet link, a 25 minute length, a folded summary and escaped text.
    "BEGIN:VEVENT", "UID:1", "SUMMARY:Weekly sync with Sam\\, Ana", "  and the team", "DTSTART;TZID=Asia/Kolkata:20261112T160000", "DTEND;TZID=Asia/Kolkata:20261112T162500",
    "LOCATION:Room 4", "X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij", "DESCRIPTION:Agenda\\nNotes", "BEGIN:VALARM", "TRIGGER:-PT10M", "SUMMARY:ignored", "END:VALARM", "END:VEVENT",
    // UTC, with a DURATION; the Zoom link sits in the description.
    "BEGIN:VEVENT", "UID:2", "SUMMARY:Board call", "DTSTART:20261113T093000Z", "DURATION:PT1H", "DESCRIPTION:Join https://zoom.us/j/123?pwd=x before 3", "END:VEVENT",
    // A whole day: 9:00 that day, no length.
    "BEGIN:VEVENT", "UID:3", "SUMMARY:Holiday", "DTSTART;VALUE=DATE:20261120", "DTEND;VALUE=DATE:20261121", "END:VEVENT",
    // A floating time, read in the reader's zone; Outlook's zone name is unknown here and reads the same way.
    "BEGIN:VEVENT", "UID:4", "SUMMARY:Dentist", "DTSTART:20261114T110000", "DTEND:20261114T113000", "LOCATION:Smile Clinic", "END:VEVENT",
    "BEGIN:VEVENT", "UID:5", "SUMMARY:Payroll", "DTSTART;TZID=India Standard Time:20261116T100000", "DTEND;TZID=India Standard Time:20261116T101500", "END:VEVENT",
    // Over already, cancelled, and a weekly standup that started in October and is held once, at its next time.
    "BEGIN:VEVENT", "UID:6", "SUMMARY:Gone", "DTSTART;TZID=Asia/Kolkata:20261110T090000", "DTEND;TZID=Asia/Kolkata:20261110T100000", "END:VEVENT",
    "BEGIN:VEVENT", "UID:7", "SUMMARY:Cancelled thing", "STATUS:CANCELLED", "DTSTART;TZID=Asia/Kolkata:20261118T090000", "END:VEVENT",
    "BEGIN:VEVENT", "UID:8", "SUMMARY:Standup", "DTSTART;TZID=Asia/Kolkata:20261007T093000", "DTEND;TZID=Asia/Kolkata:20261007T094500", "RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=WE", "END:VEVENT",
    // A daily rule that ended, and the same event twice.
    "BEGIN:VEVENT", "UID:9", "SUMMARY:Old daily", "DTSTART;TZID=Asia/Kolkata:20261001T080000", "DTEND;TZID=Asia/Kolkata:20261001T081000", "RRULE:FREQ=DAILY;UNTIL=20261031T000000Z", "END:VEVENT",
    "BEGIN:VEVENT", "UID:10", "SUMMARY:Dentist", "DTSTART:20261114T110000", "DTEND:20261114T113000", "END:VEVENT",
    "END:VCALENDAR", ""].join("\r\n");
  const got = M.readICS(ics, { now, timeZone }).map(e => [e.title, e.start.toISOString(), e.dur, e.place, e.repeats]);
  assert.deepEqual(got, [
    ["Weekly sync with Sam, Ana and the team", at(12, 16), 25, "https://meet.google.com/abc-defg-hij", false],
    ["Board call", "2026-11-13T09:30:00.000Z", 60, "https://zoom.us/j/123?pwd=x", false],
    ["Dentist", at(14, 11), 30, "Smile Clinic", false],
    ["Payroll", at(16, 10), 15, "", false],
    ["Standup", at(18, 9, 30), 15, "", true], // this morning's 9:30 ended at 9:45; the next is held
    ["Holiday", at(20, 9), null, "", false]
  ]);
  // The pieces: content lines, durations, dates and repeats.
  assert.deepEqual(M.contentLine('DTSTART;TZID="America/New_York":20261112T160000'), { name: "DTSTART", params: { TZID: "America/New_York" }, value: "20261112T160000" });
  assert.deepEqual(["PT30M", "PT1H30M", "P1D", "P1W", "PT0M", "x"].map(M.durationMinutes), [30, 90, 1440, 10080, null, null]);
  assert.equal(M.whenOf("20261112T160000Z").toISOString(), "2026-11-12T16:00:00.000Z");
  assert.equal(M.whenOf("20261112", { VALUE: "DATE" }, timeZone).toISOString(), at(12, 9));
  assert.equal(M.whenOf("20261332", {}, timeZone), null);
  assert.equal(M.nextStart(new Date(at(7, 9, 30, 10)), "FREQ=WEEKLY", now).toISOString(), at(11, 9, 30), "a weekly rule lands on this Wednesday: at 10:00 the hour-long 9:30 is still on");
  assert.equal(M.nextStart(new Date(at(7, 9, 30, 10)), "FREQ=WEEKLY", now, 15).toISOString(), at(18, 9, 30), "a 15 minute one ended at 9:45, so next week's is held");
  assert.equal(M.nextStart(new Date(at(7, 9, 30, 10)), "FREQ=MONTHLY", now).toISOString(), at(7, 9, 30, 12), "monthly keeps the day of the month");
  assert.equal(M.nextStart(new Date(at(1, 8, 0, 10)), "FREQ=DAILY;COUNT=3", now).toISOString(), at(1, 8, 0, 10), "a rule that ran out gives the first start, which is then left out");
  assert.equal(M.unescape("a\\, b\\; c\\nd\\\\e"), "a, b; c\nd\\e");
  assert.equal(M.readICS("", { now, timeZone }).length, 0);
  assert.equal(M.readICS("not a calendar", { now, timeZone }).length, 0);
  // Big files stay quick: 5,000 events read in well under a second.
  const many = "BEGIN:VCALENDAR\r\n" + Array.from({ length: 5000 }, (_, i) => "BEGIN:VEVENT\r\nSUMMARY:E" + i + "\r\nDTSTART:2026" + String(11 + (i % 2)).padStart(2, "0") + String(1 + (i % 28)).padStart(2, "0") + "T120000Z\r\nEND:VEVENT").join("\r\n") + "\r\nEND:VCALENDAR";
  const t0 = performance.now(); const big = M.readICS(many, { now, timeZone }); assert.ok(performance.now() - t0 < 1000, "quick");
  assert.equal(big.length, 100, "at most 100 shown");
  // The sheet's words.
  for (const w of ["Your calendar file", ", read on this device. Nothing is uploaded.", ">Hold<", "Hold all ", "Each one becomes a private reminder in Coming up, with the same alerts as Remind me.", "No upcoming events in this file."]) assert.ok(src.includes(w), "calimport.js says: " + w);
  assert.match(src, /el\.setAttribute\("role", "dialog"\); el\.setAttribute\("aria-modal", "true"\); el\.setAttribute\("aria-labelledby", "ci-t"\)/, "a named modal dialog");
});

test("the app: inside remmynd for iPhone, alerts go to the phone through the bridge, with the same words", () => {
  const push = readFileSync(join(root, "public/push.js"), "utf8"), app = readFileSync(join(root, "public/app.js"), "utf8");
  assert.ok(push.includes('const NATIVE = window.__rmNative && window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.remmynd ? window.webkit.messageHandlers.remmynd : null;'));
  assert.ok(push.includes('const SUPPORTED = !!NATIVE || ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window && RM.OWN);'), "the web path is unchanged");
  for (const w of ['native("schedule", { alerts: alerts.map(a => ({ id: a.id, at: a.at, kind: a.kind, share: a.share, ...words(a) })) })', 'native("cancel", { ids: mine.map(a => a.id) })', 'native("test", { title: d.r.t, share: d.share })', 'native("badge", { n })', 'native("next", up ? { title: up.title, start: at(up), share: up.share, dur: up.dur || 60 } : { none: true })', 'native("permission", { ask: false })', "window.__rmNativeReply = (req, result) =>"]) assert.ok(push.includes(w), "push.js: " + w);
  assert.doesNotMatch(push, /if \(NATIVE\)[^\n]*\/push\//, "the app path never talks to the push server");
  // The words match sw.js, kind by kind.
  const sw = readFileSync(join(root, "public/sw.js"), "utf8");
  for (const w of ['": did you make it?", body: "Tap Done, or Not yet to pick another time."', '" has started", body: "Nudge " + (a.n || 1) + " of 3. Tap to open."', 'body: "You asked to be reminded now. Tap to open."', '" is starting now", body: place ? "Tap to open " + place : "Tap to see the details"', '" started at " + timeStr(a.start), body: place ? "Tap to open " + place : "Tap to see the details"', 'const place = a.place ? short(a.place) : "";']) assert.ok(push.includes(w) && sw.includes(w), "both say " + w);
  // The page counts as installed in the app, and the Remind me line promises a notification there.
  assert.ok(app.includes('const STANDALONE=matchMedia("(display-mode: standalone)").matches||navigator.standalone===true||!!window.__rmNative;'));
  assert.ok(app.includes('const PUSH_OK=!!window.__rmNative||('));
  // Without the app nothing changes: run push.js's top in a bare window and see the web branch chosen.
  const line = push.split("\n").find(l => l.trim().startsWith("const NATIVE ="));
  const pick = new Function("window", line.trim().replace("const NATIVE =", "return ")); 
  assert.equal(pick({}), null);
  assert.equal(pick({ __rmNative: { platform: "ios" }, webkit: { messageHandlers: { remmynd: "handler" } } }), "handler");
  assert.equal(pick({ webkit: { messageHandlers: { remmynd: "handler" } } }), null, "a handler without the flag isn't the app");
});

test("the app, natively: Apple's app-site file for passkeys and links, the app-only look, Talk and video calls through the bridge", async () => {
  const worker = (await import("../worker/index.js")).default, W = await import("../worker/appsite.js");
  // The Worker's main module may export only handlers and entrypoint classes (workerd refuses anything else), so the app-site data lives apart.
  assert.deepEqual(Object.keys(await import("../worker/index.js")).sort(), ["Internal", "default"], "worker/index.js exports only its handler and the internal entrypoint");
  // Passkeys inside remmynd for iPhone need this file: the app may use credentials for remmynd.space.
  const res = await worker.fetch(new Request("https://remmynd.space/.well-known/apple-app-site-association"), shellEnv());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/json", "served as JSON, with no redirect and no extension");
  const site = await res.json();
  assert.deepEqual(site.webcredentials, { apps: ["TT8BA4JZW6.space.remmynd.app"] });
  assert.deepEqual(site.applinks.details[0].appIDs, ["TT8BA4JZW6.space.remmynd.app"]);
  assert.deepEqual(site.applinks.details[0].components.map(c => c["/"]), ["/r/*", "/new", "/new/*", "/x/*", "/d/*", "/dare/*", "/f/*"], "shared reminders, /new, challenge, drop, dare and friend links open in the app");
  assert.equal(W.IOS_APP, "TT8BA4JZW6.space.remmynd.app");
  assert.equal((await worker.fetch(new Request("https://remmynd.space/.well-known/apple-app-site-association", { method: "POST" }), shellEnv())).status, 405);
  assert.doesNotMatch(JSON.stringify(site), /@|email|user/i, "nothing about anyone in it");
  // The app-only look: chrome hidden under html.native, the website untouched.
  const css = readFileSync(join(root, "public/app.css"), "utf8"), app = readFileSync(join(root, "public/app.js"), "utf8"), push = readFileSync(join(root, "public/push.js"), "utf8");
  assert.ok(css.includes('.native #hero,.native #try,.native .facts,.native .site-foot,.native .menu-btn,.native #view .fine,.native #nav-right[href="/#example"],.native a.row-link[href^="/hosts"],.native #home-link{display:none!important}'));
  assert.ok(css.includes("html.native{--font:-apple-system,BlinkMacSystemFont,"), "the system font in the app");
  const block = css.slice(css.indexOf("/* Inside remmynd for iPhone"));
  for (const rule of block.split("}").filter(r => /\{/.test(r) && !/^\s*\/\*/.test(r.trim().replace(/\/\*[\s\S]*?\*\//g, "").trim() ? "" : "/*"))) assert.match(rule.replace(/\/\*[\s\S]*?\*\//g, ""), /\.native/, "every rule in the app block is app-only: " + rule.trim().slice(0, 60));
  // Talk in the app goes to the phone's own speech recognizer, and a line with a time is made, as Enter makes it.
  assert.ok(app.includes("if(NATIVE_TALK||canTalk(window))T.btn.hidden=false;"), "the mic shows in the app even where the web's speech API doesn't work");
  assert.ok(app.includes('if(NATIVE_TALK)return nativeTalk();import("/talk.js")'), "the app path never loads talk.js");
  assert.ok(app.includes('P.ask("talk",{lang:navigator.language||"en-US"},180000)'));
  assert.ok(app.includes("if(timed(R.parse(t,{timeZone:TZ})))make(t);"));
  assert.ok(push.includes("ask: NATIVE ? native : null"), "only the app gets the bridge");
  // Video call on a held reminder, in the app only.
  assert.ok(app.includes("(window.__rmNative?'<button type=\"button\" class=\"btn ink s-call\" id=\"s-call\">Video call for this</button>':'')"));
  assert.ok(app.includes('P.ask("call",{title:c.r.t,start:c.start.getTime(),dur:c.r.d||5,share:c.share})'));
});

test("the app is a paid product: no free or no-account lines inside it, the website unchanged", () => {
  const app = readFileSync(join(root, "public/app.js"), "utf8"), css = readFileSync(join(root, "public/app.css"), "utf8"), html = readFileSync(join(root, "public/index.html"), "utf8");
  assert.ok(app.includes("'<b>remmynd</b><span>Reminders that make sure it happens.'+(window.__rmNative?'':' Free, no account needed, no tracking.')+'</span>'"), "the app's link preview drops the free line; the web keeps it");
  assert.ok(css.includes(".native .rp-sub{display:none}"));
  assert.ok(html.includes('<p class="rp-sub">No account. The reminder travels in the link.</p>'), "the website keeps it");
  // Everything else that says free on the page is already hidden in the app.
  for (const sel of ["#hero", ".facts", ".site-foot"]) assert.ok(css.includes(".native " + sel), sel + " is hidden in the app");
});

test("repeats: the line says how it repeats, and a leading \"Weekly\" stays in the name", () => {
  const now = new Date("2026-11-15T10:00:00Z"), tz = "Asia/Kolkata"; // a Sunday, 3:30 PM in Kolkata
  const read = l => { const p = R.parse(l, { now, timeZone: tz }); return [p.title, p.repeat, p.start && p.start.toISOString()]; };
  assert.deepEqual(read("Gym every weekday 7am"), ["Gym", "w:1,2,3,4,5", "2026-11-16T01:30:00.000Z"]);
  assert.deepEqual(read("Standup weekdays 10am"), ["Standup", "w:1,2,3,4,5", "2026-11-16T04:30:00.000Z"]);
  assert.deepEqual(read("Yoga every Tue and Thu 6pm"), ["Yoga", "w:2,4", "2026-11-17T12:30:00.000Z"], "the first of those days to come");
  assert.deepEqual(read("Call Mum every Sun 7:30pm"), ["Call Mum", "w:0", "2026-11-15T14:00:00.000Z"]);
  assert.deepEqual(read("Meds every day 8am"), ["Meds", "d", "2026-11-16T02:30:00.000Z"]);
  assert.deepEqual(read("Water plants every 3 days"), ["Water plants", "3d", "2026-11-16T03:30:00.000Z"], "no time: 9 AM, as a bare date gets");
  assert.deepEqual(read("Bins every other week Thu 8pm"), ["Bins", "2w", "2026-11-19T14:30:00.000Z"]);
  assert.deepEqual(read("Pay rent monthly on the 1st 9am"), ["Pay rent", "m", "2026-12-01T03:30:00.000Z"]);
  assert.deepEqual(read("Mum's birthday every year Mar 3"), ["Mum's birthday", "y", "2027-03-03T03:30:00.000Z"]);
  assert.deepEqual(read("Weekly sync Mon 10am"), ["Weekly sync", "w", "2026-11-16T04:30:00.000Z"]);
  assert.deepEqual(read("Walk every evening"), ["Walk", "d", "2026-11-15T13:30:00.000Z"]);
  assert.deepEqual(read("Dentist Tue 4pm"), ["Dentist", null, "2026-11-17T10:30:00.000Z"], "a one-off stays a one-off");
  assert.ok(R.parse("Gym every weekday 7am", { now, timeZone: tz }).tokens.some(t => t.type === "repeat"));
});

test("repeats: the next time keeps the wall clock, the weekday and the month's last day", () => {
  const ny = "America/New_York";
  const next = (start, rule, after, tz = ny) => R.nextOccurrence(R.parseStart(start, tz), rule, { after: R.parseStart(after, tz), timeZone: tz }).toISOString();
  assert.equal(next("2026-03-01 07:00", "d", "2026-03-08 06:00"), "2026-03-08T11:00:00.000Z", "still 7:00 after the clocks change");
  assert.equal(next("2026-11-16 07:00", "w:1,2,3,4,5", "2026-11-20 08:00"), "2026-11-23T12:00:00.000Z", "Friday's done: Monday");
  assert.equal(next("2026-11-19 20:00", "2w", "2026-11-19 21:00"), "2026-12-04T01:00:00.000Z");
  assert.equal(next("2027-01-31 09:00", "m", "2027-01-31 10:00", "UTC"), "2027-02-28T09:00:00.000Z", "the 31st falls on the last day");
  assert.equal(next("2027-01-31 09:00", "m", "2027-02-28 10:00", "UTC"), "2027-03-31T09:00:00.000Z", "and comes back to the 31st");
  assert.equal(next("2028-02-29 09:00", "y", "2028-03-01 00:00", "UTC"), "2029-02-28T09:00:00.000Z");
  assert.equal(next("2026-11-16 07:00", "d", "2026-11-10 00:00"), "2026-11-16T12:00:00.000Z", "before it starts, the start itself");
  assert.equal(R.nextOccurrence(new Date(), "every day"), null, "not a rule");
  assert.deepEqual(["d", "3d", "w", "2w", "w:1,2,3,4,5", "w:0,6", "w:1,4", "2w:1,2,3,4,5", "m", "y"].map(R.describeRepeat),
    ["Every day", "Every 3 days", "Every week", "Every 2 weeks", "Every weekday", "Every weekend", "Every Monday and Thursday", "Every 2 weeks on weekdays", "Every month", "Every year"]);
  assert.equal(R.describeRepeat("x"), "");
});

test("repeats: links carry the rule, and calendars repeat in local time", () => {
  const ev = { title: "Gym", start: "2026-11-16 07:00", timeZone: "Asia/Kolkata", repeat: "w:5,1,2,3,4" };
  const link = R.createLink(ev), back = R.decode(link);
  assert.equal(back.repeat, "w:1,2,3,4,5", "kept in its one written form");
  assert.equal(R.decode(R.createLink({ ...ev, repeat: undefined })).repeat, undefined, "a one-off has no r");
  assert.throws(() => R.createLink({ ...ev, repeat: "fortnightly" }), /repeat must be a rule/);
  const ics = R.toICS(ev).split("\r\n");
  assert.ok(ics.includes("DTSTART;TZID=Asia/Kolkata:20261116T070000"), "local time, so it never slips a weekday");
  assert.ok(ics.includes("RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"));
  assert.ok(!R.toICS({ ...ev, repeat: undefined }).includes("RRULE"), "a one-off has no RRULE");
  assert.match(R.googleCalendarUrl(ev), /&recur=RRULE%3AFREQ%3DWEEKLY%3BBYDAY%3DMO%2CTU%2CWE%2CTH%2CFR&ctz=Asia%2FKolkata$/);
  assert.equal(R.repeatRRule("2w"), "FREQ=WEEKLY;INTERVAL=2");
  assert.equal(R.fromQuery("?t=Gym&at=2026-11-16T07:00&tz=Asia/Kolkata&repeat=d").repeat, "d");
});

test("repeats on the page: 7 times of alerts, Done moves it on, Undo brings it back, a missed time moves on when the next comes", async () => {
  const { writeFileSync, mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { pathToFileURL } = await import("node:url");
  const dir = mkdtempSync(join(tmpdir(), "rm-repeat-")), file = join(dir, "repeat.mjs");
  writeFileSync(file, readFileSync(join(root, "public/repeat.js"), "utf8").replace('"/remmynd.js"', JSON.stringify(pathToFileURL(join(root, "lib/remmynd.js")).href)));
  const M = await import(pathToFileURL(file).href);
  let n = 0; const rid = () => "id" + n++;
  const hour = 36e5, day = 864e5, now = Math.floor(Date.now() / 6e4) * 6e4; // times fall on whole minutes

  // Every day: 7 times in the window, each with the start and the check, the last one asking to open remmynd.
  let alerts = M.plan({ r: { t: "Meds", d: 30, r: "d" }, start: new Date(now + hour), first: now + hour, z: "UTC", share: "s" }, "k", rid);
  assert.equal(alerts.length, 14);
  assert.deepEqual([...new Set(alerts.map(a => a.kind))], ["start", "check"]);
  assert.equal(alerts.filter(a => a.last).length, 1);
  assert.equal(alerts.filter(a => a.kind === "start").pop().last, true);
  // Every week: only 2 fit in 14 days.
  alerts = M.plan({ r: { t: "Bins", r: "w" }, start: new Date(now + hour), first: now + hour, z: "UTC", share: "s" }, "k", rid);
  assert.equal(alerts.filter(a => a.kind === "start").length, 2);

  // A small page: the reminders store and push.js.
  const store = new Map(), calls = [];
  globalThis.window = {
    remmyndDB: { getAll: async s => s === "reminders" ? [...store.values()] : [{ rkey: "gym", kind: "start", at: now - day, shown: false }],
      put: async (s, v) => { store.set(v.rkey, v); }, del: async (s, k) => { store.delete(k); } },
    __rmPush: { cancel: async k => calls.push(["cancel", k]), remind: d => calls.push(["remind", d.rkey, d.start.getTime()]) }
  };
  try {
    const t0 = now + hour;
    store.set("gym", { rkey: "gym", title: "Gym", start: t0, first: t0, dur: 60, rep: "d", z: "UTC", state: "held", share: "s" });
    const y = await M.done(store.get("gym"));
    assert.equal(y.start, t0 + day, "on to tomorrow");
    const copy = [...store.values()].find(r => r.of === "gym");
    assert.deepEqual([copy.state, copy.start, copy.rep], ["kept", t0, ""], "this time is kept, and counts");
    assert.deepEqual(calls, [["cancel", "gym"], ["remind", "gym", t0 + day]], "alerts start again from the next time");
    await M.undo(copy.rkey);
    assert.equal(store.get("gym").start, t0, "Undo brings that time back");
    assert.ok(![...store.values()].some(r => r.of), "and the copy goes");

    // Not opened for three days: it moves on to today's time, and the alerts are topped up.
    calls.length = 0;
    const old = now - 3 * day - hour;
    store.set("gym", { rkey: "gym", title: "Gym", start: old, first: old, dur: 60, rep: "d", z: "UTC", state: "held", share: "s" });
    assert.equal(await M.tend(), true);
    assert.equal(store.get("gym").start, old + 3 * day, "the latest time that has come");
    assert.deepEqual(calls.map(c => c[0]), ["cancel", "remind"]);
    assert.deepEqual(M.upcoming({ ...store.get("gym") }, 3), [old + 3 * day, old + 4 * day, old + 5 * day]);
  } finally { delete globalThis.window; }
});

test("repeats through the connector: from a line, as a rule, and read back", async () => {
  const worker = (await import("../worker/index.js")).default;
  const V = "2026-07-28", env = shellEnv();
  const meta = { "io.modelcontextprotocol/protocolVersion": V, "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
  const tool = async (name, args) => (await (await worker.fetch(new Request("https://remmynd.space/mcp", { method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": V, "mcp-method": "tools/call", "mcp-name": name },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: meta } }) }), env)).json()).result;
  let out = await tool("make_reminder_from_text", { text: "Gym every weekday 7am", time_zone: "Asia/Kolkata", now: "2026-11-15T10:00:00Z" });
  assert.equal(out.isError, false);
  assert.deepEqual([out.structuredContent.title, out.structuredContent.repeat, out.structuredContent.starts_at], ["Gym", "Every weekday", "2026-11-16T01:30:00.000Z"]);
  assert.equal(R.decode(out.structuredContent.link).repeat, "w:1,2,3,4,5");
  assert.match(out.content[0].text, /Every weekday/);
  out = await tool("make_reminder_link", { title: "Rent", start: "2026-12-01T09:00", time_zone: "Europe/London", repeat: "m" });
  assert.equal(out.structuredContent.repeat, "Every month");
  assert.equal((await tool("read_reminder_link", { link: out.structuredContent.link })).structuredContent.repeat, "Every month");
  out = await tool("make_reminder_link", { title: "Rent", start: "2026-12-01T09:00", time_zone: "Europe/London", repeat: "sometimes" });
  assert.equal(out.isError, true);
  out = await tool("make_reminder_from_text", { text: "Dentist Tue 4pm", time_zone: "Europe/London", now: "2026-11-11T10:00:00Z" });
  assert.equal(out.structuredContent.repeat, "", "a one-off says so with an empty string");
});

test("launch countdown: the card for a landing page, and the launch kit that makes it from one line", async () => {
  const worker = (await import("../worker/index.js")).default;
  const { launchHTML, launchUnits, EMBED_CSP } = await import("../worker/embed.js");
  const env = shellEnv();
  const get = (path, init) => worker.fetch(new Request("https://remmynd.space" + path, init), env);
  const ev = { title: "Demo <day>", start: "2027-03-05T18:00", timeZone: "Asia/Kolkata", durationMinutes: 90, host: "North<wind>", location: "https://lu.ma/demo" };
  const code = R.createLink(ev).split("/r/")[1], counted = R.createLink({ ...ev, count: true }).split("/r/")[1];

  // The card: four numbers, the title and time, Remind me, Add to calendar, and the way back to the kit.
  const res = await get("/embed/" + code + "?size=launch&theme=dark");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-security-policy"), EMBED_CSP, "the same strict policy as the small card");
  const html = await res.text();
  assert.match(html, /class="em em-launch"/);
  assert.match(html, /<html lang="en" data-theme="dark">/);
  for (const u of ["d", "h", "m", "s"]) assert.ok(html.includes('data-u="' + u + '"'), "the " + u + " unit");
  assert.ok(html.includes("Demo &lt;day&gt;") && html.includes("From North&lt;wind&gt;") && !html.includes("<day>"), "the title and host are escaped");
  assert.ok(html.includes('href="https://remmynd.space/r/' + code + '"'), "Remind me opens the reminder");
  assert.ok(html.includes("https://calendar.google.com/calendar/render?action=TEMPLATE"), "Google Calendar");
  assert.ok(html.includes('href="https://remmynd.space/ics?d='), "Apple and Outlook through the calendar file");
  assert.ok(html.includes('href="https://remmynd.space/launch"') && html.includes("Make yours with remmynd"), "every card leads back to the kit");
  assert.ok(!html.includes("el-count"), "no count line unless the host turned the count on");
  assert.match(await (await get("/embed/" + counted + "?size=launch")).text(), /Be among the first to get reminded/, "the count on, under 10: an invitation, not a small number");
  assert.match(await (await get("/embed/example?size=launch")).text(), /em-launch[^>]*data-example/);

  // How many will be reminded, from 10, as on the small card.
  const r = R.decode(R.createLink({ ...ev, count: true }));
  const shown = launchHTML(r, { link: "https://remmynd.space/r/x", origin: "https://remmynd.space", count: 312, counted: true, now: r.start.getTime() - 864e5 });
  assert.match(shown, /<b>312<\/b> people will be reminded/);
  assert.match(launchHTML(r, { link: "x", origin: "https://remmynd.space", now: r.start.getTime() + 60e3 }), /<p class="el-live">Live now<\/p>/, "from the start: Live now");
  assert.match(launchHTML(r, { link: "x", origin: "https://remmynd.space", now: r.start.getTime() + 2 * 36e5 }), /<p class="el-live">Ended<\/p>/, "after the end: Ended");
  assert.deepEqual(launchUnits(1e9, 1e9 - (2 * 86400 + 3 * 3600 + 4 * 60 + 5) * 1000), [2, 3, 4, 5]);
  assert.deepEqual(launchUnits(1e9, 1e9 + 5000), [0, 0, 0, 0], "never below zero");

  // The kit: one line in, the card previewed from the real link, the snippets filled in, the link kept in My links.
  const page = readFileSync(join(root, "public/launch/index.html"), "utf8"), js = readFileSync(join(root, "public/launch.js"), "utf8");
  assert.ok(page.includes('id="lk-line"') && page.includes('id="lk-count" type="checkbox" checked'), "one line, and the count on by default");
  assert.ok(page.includes('src="/embed/example?size=launch"'), "the preview starts with the example");
  assert.ok(page.includes('<script type="module" src="/launch.js"></script>') && page.includes('<script src="/db.js" defer></script>'));
  assert.ok(js.includes('import * as R from "/remmynd.js"') && js.includes("R.createLink(ev"), "the link is made on the device, with the library");
  for (const f of ["R.embedHTML(link)", "R.liveBadgeHTML(link)", "R.liveBadgeMarkdown(link)", "R.discordLine(link)", 'import("/qr.js")']) assert.ok(js.includes(f), "the kit offers " + f);
  assert.ok(js.includes('window.remmyndDB.put("links"'), "kept in My links");
  assert.ok(readFileSync(join(root, "public/hosts/index.html"), "utf8").includes('href="/launch">Make a launch countdown</a>'), "For hosts leads to the kit");
  assert.ok(!firstVisit({ cache: true }).some(f => /^launch/.test(f)), "the app's first visit loads none of the kit");
});

test("calendar feed and email in: one private address each, kept only as a hash, for signed-in accounts", async () => {
  const F = await import("../worker/feed.js");
  const now = Date.parse("2026-11-15T10:00:00Z"), day = 864e5;
  // A store in memory with only what the feed and email-in use.
  const feeds = new Map(), items = [], mails = [], sessions = new Map();
  const store = {
    ready: async () => {},
    session: async h => sessions.get(h) || null, extendSession: async () => {}, userById: async id => id === "u1" ? { id: "u1", email: "a@example.com", email_alerts: 1 } : null,
    feedOf: async (u, k) => feeds.get(u + k) || null, feedByToken: async (k, h) => [...feeds.values()].find(f => f.kind === k && f.token_hash === h) || null,
    setFeed: async (u, k, h) => feeds.set(u + k, { user_id: u, kind: k, token_hash: h }), deleteFeed: async (u, k) => feeds.delete(u + k),
    reminders: async () => items.map(i => ({ key: i.key, data: i.data })), putItems: async (u, list) => items.push(...list), setMails: async (u, k, list) => mails.push(...list)
  };
  const token = "s".repeat(40), sh = (await import("node:crypto")).createHash("sha256").update(token).digest("base64url");
  sessions.set(sh, { user_id: "u1", expires: now + 30 * day });
  const call = (path, body, extra = {}) => F.handleFeeds(new Request("https://remmynd.space" + path, { method: "POST", headers: { origin: "https://remmynd.space", cookie: "rm_s=" + token, "content-type": "application/json", ...extra }, body: JSON.stringify(body) }), {}, new URL("https://remmynd.space" + path), { store, now });

  // The addresses: made on first ask, shown once, only their hash kept; a new one stops the old.
  let r = await (await call("/api/feeds", { kind: "cal" })).json();
  assert.match(r.address, /^webcal:\/\/remmynd\.space\/cal\/[A-Za-z0-9_-]{32}\.ics$/);
  const calToken = r.address.match(/cal\/(.{32})\.ics/)[1];
  assert.ok(![...feeds.values()].some(f => JSON.stringify(f).includes(calToken)), "only the hash is kept");
  const inbox = (await (await call("/api/feeds", { kind: "in" })).json()).address;
  assert.match(inbox, /^in-[a-z0-9]{32}@remmynd\.space$/, "lower case, as email addresses are read");
  assert.equal((await call("/api/feeds", { kind: "cal" }, { origin: "https://evil.example" })).status, 403, "only from this site");
  assert.equal((await F.handleFeeds(new Request("https://remmynd.space/api/feeds", { method: "POST", headers: { origin: "https://remmynd.space" }, body: "{}" }), {}, new URL("https://remmynd.space/api/feeds"), { store, now })).status, 401, "signed in only");
  assert.equal((await call("/api/feeds", { kind: "x" })).status, 400);

  // The calendar: held, shared reminders; repeats as repeating events in local time; private links never.
  items.push(
    { key: "gym", data: JSON.stringify({ rkey: "gym", title: "Gym, early", start: now + day, first: now + day, dur: 60, rep: "w:1,2,3,4,5", z: "Asia/Kolkata", state: "held", share: "https://remmynd.space/r/gym" }) },
    { key: "secret", data: JSON.stringify({ rkey: "secret", title: "Secret", start: now + day, dur: 30, state: "held", share: "https://remmynd.space/#abc" }) },
    { key: "kept", data: JSON.stringify({ rkey: "kept", title: "Kept", start: now + day, dur: 30, state: "kept", share: "https://remmynd.space/r/k" }) });
  let res = await F.calendarResponse(new Request("https://remmynd.space/cal/" + calToken + ".ics"), {}, new URL("https://remmynd.space/cal/" + calToken + ".ics"), { store, now });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/calendar; charset=utf-8");
  const ics = await res.text();
  assert.ok(ics.includes("SUMMARY:Gym\\, early") && ics.includes("RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR") && ics.includes("DTSTART;TZID=Asia/Kolkata:20261116T153000"));
  assert.ok(!ics.includes("Secret") && !ics.includes("SUMMARY:Kept"), "no private links, nothing done");
  assert.ok(ics.includes("REFRESH-INTERVAL;VALUE=DURATION:PT3H"));
  r = await (await call("/api/feeds/reset", { kind: "cal" })).json();
  res = await F.calendarResponse(new Request("https://remmynd.space/cal/" + calToken + ".ics"), {}, new URL("https://remmynd.space/cal/" + calToken + ".ics"), { store, now });
  assert.equal(res.status, 404, "the old address stops at once");

  // Email in: the subject read like the capture bar; where it has no time, the body's first line that does.
  const mail = (subject, body) => "From: Lu <x@lu.ma>\r\nSubject: " + subject + "\r\nContent-Type: text/plain\r\n\r\n" + body;
  let e = F.reminderFromEmail(mail("Fwd: Dentist Tue 4pm", "See you then"), { now: new Date(now), timeZone: "Europe/London" });
  assert.deepEqual([e.title, e.start.toISOString()], ["Dentist", "2026-11-17T16:00:00.000Z"]);
  e = F.reminderFromEmail(mail("Your booking: Demo day", "> old quote Mon 9am\r\nWhen: Friday 5pm\r\nWhere: lu.ma/demo"), { now: new Date(now), timeZone: "Europe/London" });
  assert.deepEqual([e.title, e.start.toISOString()], ["Your booking: Demo day", "2026-11-20T17:00:00.000Z"], "the subject names it, the body times it, quotes skipped");
  assert.equal(F.reminderFromEmail(mail("Hello", "No time here"), { now: new Date(now) }), null);
  assert.equal(F.emailText("Subject: =?utf-8?B?" + Buffer.from("Café Fri 5pm").toString("base64") + "?=\r\n\r\nx").subject, "Café Fri 5pm", "encoded subjects are read");

  // Delivered: into the account, with its email alerts, and a reply; an unknown address is refused.
  const sent = [], inTok = inbox.slice(3, 35);
  const got = await F.receiveEmail({ to: "in-" + inTok + "@remmynd.space" }, {}, { store, raw: mail("Dentist Tue 4pm", ""), now, mailer: async m => { sent.push(m); return 202; } });
  assert.ok(got && items.some(i => i.key === got.rkey && JSON.parse(i.data).from === "email"));
  assert.ok(mails.length >= 1, "its email alerts are scheduled");
  assert.match(sent[0].subject, /^Added: Dentist/);
  let rejected = "";
  await F.receiveEmail({ to: "in-" + "z".repeat(32) + "@remmynd.space", setReject: m => (rejected = m) }, {}, { store, raw: "" });
  assert.match(rejected, /isn't in use/);
  await F.receiveEmail({ to: "in-" + inTok + "@remmynd.space" }, {}, { store, raw: mail("Hello", "nothing"), now, mailer: async m => { sent.push(m); return 202; } });
  assert.match(sent[1].subject, /couldn't find a time/, "no time: nothing added, and a reply says why");

  // The account sheet offers both; the Worker routes them; the schema has the table; deleting an account deletes them.
  const acct = readFileSync(join(root, "public/account.js"), "utf8"), idx = readFileSync(join(root, "worker/index.js"), "utf8"), acc = readFileSync(join(root, "worker/account.js"), "utf8");
  assert.ok(acct.includes('feedRow("cal"') && acct.includes('feedRow("in"'));
  assert.ok(idx.includes('url.pathname.startsWith("/cal/")') && idx.includes("async email(message, env, ctx)"));
  assert.ok(readFileSync(join(root, "worker/schema.sql"), "utf8").includes("CREATE TABLE IF NOT EXISTS feeds") && acc.includes('"mails", "feeds", "pro", "hosts", "launches", "launches_gone", "follows", "follow_mails"]'));
});

/* remmynd Pro: an account with a session, as the account tests make one, for the Pro tests. */
function proAccount(store, id, email, now) {
  const token = (id + "-session-token").padEnd(32, "x");
  store.t.users.set(id, { id, email, created: now, email_alerts: 1, stop_token: "s".repeat(24) });
  store.t.sessions.set(createHash("sha256").update(token).digest("base64url"), { user_id: id, created: now, expires: now + 3650 * 864e5 }); // outlives the tests' jumps in time
  return "rm_s=" + token;
}

test("remmynd Pro on the website: Polar's checkout carries the account, and its signed notices and Restore set one status", async () => {
  const P = await import("../worker/pro.js");
  const { createHmac } = await import("node:crypto");
  const store = memoryStore(), base = "https://remmynd.space", day = 864e5;
  let now = Date.parse("2026-11-20T08:00:00Z");
  const me = proAccount(store, "u1", "ana@example.com", now), other = proAccount(store, "u2", "ben@example.com", now);
  const key = Buffer.from("a-32-byte-signing-key-for-tests!!"), secret = "whsec_" + key.toString("base64");
  const env = { PRO_ON: "1", POLAR_ACCESS_TOKEN: "tok", POLAR_WEBHOOK_SECRET: secret, POLAR_PRODUCT_MONTHLY: "prod-m", POLAR_PRODUCT_YEARLY: "prod-y" };
  // A stand-in for Polar: it records what it's asked and answers from `polar`.
  const asked = [], polar = { state: null, checkout: 201 };
  const fetchFn = async (u, init = {}) => {
    const path = new URL(u).pathname, body = init.body ? JSON.parse(init.body) : null;
    asked.push({ url: String(u), method: init.method || "GET", body, auth: init.headers.authorization });
    if (path === "/v1/checkouts/") return polar.checkout === 422 && body.customer_email ? Response.json({ detail: "email" }, { status: 422 }) : Response.json({ id: "co_1", url: "https://polar.example/checkout/co_1" }, { status: 201 });
    if (path.startsWith("/v1/customers/external/")) return polar.state ? Response.json(polar.state) : Response.json({ detail: "Not found" }, { status: 404 });
    if (path === "/v1/customer-sessions/") return Response.json({ token: "t", customer_portal_url: "https://polar.example/portal/abc" }, { status: 201 });
    if (path.startsWith("/v1/subscriptions/")) return new Response(null, { status: 200 });
    return new Response("{}", { status: 404 });
  };
  const call = async (path, body, { cookie = me, origin = base, method = body === undefined ? "GET" : "POST", e = env, host = base } = {}) => {
    const headers = { "content-type": "application/json" };
    if (origin) headers.origin = origin === base ? host : origin;
    if (cookie) headers.cookie = cookie;
    const req = new Request(host + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const res = await P.handlePro(req, e, new URL(req.url), { store, now, fetchFn });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const sub = (o = {}) => ({ id: "sub_1", status: "active", product_id: "prod-m", current_period_end: new Date(now + 30 * day).toISOString(), cancel_at_period_end: false, trial_start: null, trial_end: null, ...o });
  const state = (subs, o = {}) => ({ id: "cus_1", external_id: "u1", email: "ana@example.com", active_subscriptions: subs, granted_benefits: [], ...o });
  const notice = (data, { key: k = key, at = now, id = "msg_1" } = {}) => {
    const text = JSON.stringify({ type: "customer.state_changed", timestamp: new Date(at).toISOString(), data }), ts = String(Math.floor(at / 1000));
    return { text, headers: { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": "v1," + createHmac("sha256", k).update(id + "." + ts + "." + text).digest("base64") } };
  };
  const hook = async (n, e = env) => (await P.handlePro(new Request(base + "/api/pro/polar", { method: "POST", headers: n.headers, body: n.text }), e, new URL(base + "/api/pro/polar"), { store, now, fetchFn })).status;

  // Where it stands, signed out and in. Pro shows only once it's on offer: to everyone with PRO_ON, to testers before.
  let r = await call("/api/pro", undefined, { cookie: "" });
  assert.deepEqual([r.body.signedIn, r.body.pro, r.body.offer, r.body.web, r.body.plans.monthly.price, r.body.plans.yearly.price], [false, false, true, true, "$7.99", "$79.99"]);
  assert.equal(r.body.plans.yearly.save, "2 months free", "a year is ten months' price");
  assert.ok(Math.abs(10 * parseFloat(P.PLANS.monthly.price.slice(1)) - parseFloat(P.PLANS.yearly.price.slice(1))) < 0.11, "yearly = 10 x monthly, give or take a cent");
  r = await call("/api/pro");
  assert.deepEqual([r.body.signedIn, r.body.pro, r.body.trialOpen, r.body.trialDays], [true, false, true, 7]);
  assert.match(r.body.appToken, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, "the account's token for Apple purchases is a UUID");
  const quiet = { ...env, PRO_ON: undefined, PRO_TESTERS: "Ana@Example.com, zed@example.com" };
  assert.equal((await call("/api/pro", undefined, { e: quiet })).body.offer, true, "a tester sees it before it opens");
  assert.equal((await call("/api/pro", undefined, { e: quiet, cookie: other })).body.offer, false, "nobody else does");
  assert.equal((await call("/api/pro/checkout", { plan: "monthly" }, { e: quiet, cookie: other })).status, 403);

  // Checkout: made by this server, for this account. Signed in, from this site, POST.
  assert.equal((await call("/api/pro/checkout", { plan: "yearly" }, { cookie: "" })).status, 401);
  assert.equal((await call("/api/pro/checkout", { plan: "yearly" }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await call("/api/pro/checkout", undefined, { method: "GET" })).status, 405);
  r = await call("/api/pro/checkout", { plan: "yearly" });
  assert.deepEqual([r.status, r.body.url], [200, "https://polar.example/checkout/co_1"]);
  let q = asked.pop();
  assert.equal(q.url, "https://api.polar.sh/v1/checkouts/");
  assert.equal(q.auth, "Bearer tok");
  assert.deepEqual(q.body, { products: ["prod-y"], external_customer_id: "u1", customer_email: "ana@example.com", allow_trial: true, allow_discount_codes: true, success_url: base + "/?pro=done", metadata: { account: "u1" } });
  await call("/api/pro/checkout", { plan: "monthly" }, { e: { ...env, POLAR_SANDBOX: "1", POLAR_API: "http://evil.example" } });
  assert.equal(asked.pop().url, "https://sandbox-api.polar.sh/v1/checkouts/", "the sandbox when asked; a stand-in address is ignored on the live site");
  await call("/api/pro/checkout", { plan: "monthly" }, { e: { ...env, POLAR_API: "http://localhost:8799" }, host: "http://localhost:8788" });
  assert.equal(asked.pop().url, "http://localhost:8799/v1/checkouts/", "a stand-in Polar only on a local dev server");
  polar.checkout = 422;
  assert.equal((await call("/api/pro/checkout", { plan: "monthly" })).status, 200, "an email Polar knows under another customer: tried again without it");
  assert.equal(asked.pop().body.customer_email, undefined);
  polar.checkout = 201;
  assert.equal((await call("/api/pro/checkout", { plan: "monthly" }, { e: { ...env, POLAR_ACCESS_TOKEN: "" } })).status, 503);

  // The launch code (Product Hunt): half off the first year, yearly only, while its discount is set here and before 2027.
  const launchEnv = { ...env, POLAR_DISCOUNT_LAUNCH: "disc-launch" };
  assert.equal((await call("/api/pro", undefined, { cookie: "" })).body.launch, null, "no launch offer without its discount set");
  assert.deepEqual((await call("/api/pro", undefined, { cookie: "", e: launchEnv })).body.launch, { code: "REMMYND50", percent: 50, plan: "yearly", ends: "31 December 2026" });
  r = await call("/api/pro/checkout", { plan: "yearly", code: " remmynd50 " }, { e: launchEnv });
  assert.deepEqual([r.status, r.body.code, r.body.notice], [200, "REMMYND50", undefined], "any case, spaces ignored");
  assert.equal(asked.pop().body.discount_id, "disc-launch");
  r = await call("/api/pro/checkout", { plan: "monthly", code: "REMMYND50" }, { e: launchEnv });
  assert.deepEqual([r.status, r.body.notice], [200, "The launch code is for the yearly plan."], "the monthly checkout still opens, at its price");
  assert.equal(asked.pop().body.discount_id, undefined);
  r = await call("/api/pro/checkout", { plan: "yearly", code: "FREEPRO" }, { e: launchEnv });
  assert.equal(r.body.notice, "That code isn't on offer now.");
  assert.equal(asked.pop().body.discount_id, undefined);
  r = await call("/api/pro/checkout", { plan: "yearly", code: "REMMYND50" });
  assert.equal(r.body.notice, "That code isn't on offer now.", "not set up here: the normal price");
  assert.equal(asked.pop().body.discount_id, undefined);
  r = await call("/api/pro/checkout", { plan: "yearly" }, { e: launchEnv });
  assert.equal(asked.pop().body.discount_id, undefined, "no code asked for: no discount");
  const before = now;
  now = P.LAUNCH.ends;
  assert.equal((await call("/api/pro", undefined, { cookie: "", e: launchEnv })).body.launch, null, "it ends with 2026");
  await call("/api/pro/checkout", { plan: "yearly", code: "REMMYND50" }, { e: launchEnv });
  assert.equal(asked.pop().body.discount_id, undefined);
  now = before;

  // Polar's notice, signed: the trial starts and the account is Pro.
  assert.equal(await hook(notice(state([sub({ status: "trialing", current_period_end: new Date(now + 7 * day).toISOString() })]))), 202);
  r = await call("/api/pro");
  assert.deepEqual([r.body.pro, r.body.source, r.body.plan, r.body.trial, r.body.renews, r.body.until, r.body.trialOpen], [true, "polar", "monthly", true, true, now + 7 * day, false]);
  // Only Polar's own notices count: a wrong key, an old one, no secret.
  const good = notice(state([sub()]));
  assert.equal(await hook(notice(state([sub()]), { key: Buffer.from("someone-else") })), 403);
  assert.equal(await hook(notice(state([sub()]), { at: now - 10 * 60e3 })), 403, "older than five minutes");
  assert.equal(await hook({ text: good.text + " ", headers: good.headers }), 403, "a changed body");
  assert.equal(await hook(good, { ...env, POLAR_WEBHOOK_SECRET: "" }), 403);
  assert.equal(await hook(notice(state([sub()]), { key: Buffer.from("plain-older-secret") }), { ...env, POLAR_WEBHOOK_SECRET: "plain-older-secret" }), 202, "Polar's older secrets sign with the secret's own bytes");
  // A notice about someone unknown, or about another product, changes nothing.
  assert.equal(await hook(notice(state([sub({ id: "sub_x" })], { external_id: "nobody" }))), 202);
  assert.equal(await hook(notice(state([sub({ id: "sub_9", product_id: "something-else" })], { external_id: "u2" }))), 202);
  assert.equal((await call("/api/pro", undefined, { cookie: other })).body.pro, false);

  // Paid: never twice, and no second trial.
  assert.equal(await hook(good), 202);
  r = await call("/api/pro/checkout", { plan: "yearly" });
  assert.deepEqual([r.status, r.body.error, r.body.source], [409, "You already have Pro.", "polar"]);
  // Cancelled: Pro to the end of the period, then off, with no grace.
  await hook(notice(state([sub({ cancel_at_period_end: true })])));
  r = await call("/api/pro");
  assert.deepEqual([r.body.pro, r.body.renews], [true, false]);
  now += 30 * day + 1000;
  assert.equal((await call("/api/pro")).body.pro, false, "ends on its date");
  await call("/api/pro/checkout", { plan: "monthly" });
  assert.equal(asked.pop().body.allow_trial, false, "the free trial is for an account's first purchase");

  // A payment that's late at renewal: Pro holds for three days, then stops. A refund in the middle of a period stops it at once.
  await hook(notice(state([sub({ id: "sub_2", current_period_end: new Date(now + 30 * day).toISOString() })])));
  now += 30 * day + 60e3;
  await hook(notice(state([])));
  assert.equal((await call("/api/pro")).body.pro, true, "gone at its date while set to renew: grace");
  now += P.GRACE + 60e3;
  assert.equal((await call("/api/pro")).body.pro, false);
  await hook(notice(state([sub({ id: "sub_3", current_period_end: new Date(now + 30 * day).toISOString() })])));
  now += 5 * day;
  await hook(notice(state([])));
  assert.equal((await call("/api/pro")).body.pro, false, "refunded or revoked: off now");

  // Restore asks Polar directly, so a missed notice never locks anyone out. Only this account's own state applies.
  polar.state = state([sub({ id: "sub_4", product_id: "prod-y", current_period_end: new Date(now + 365 * day).toISOString() })]);
  r = await call("/api/pro/restore", {});
  assert.deepEqual([r.status, r.body.pro, r.body.plan], [200, true, "yearly"]);
  assert.equal(asked.pop().url, "https://api.polar.sh/v1/customers/external/u1/state");
  r = await call("/api/pro/restore", {}, { cookie: other });
  assert.equal(r.body.pro, false, "someone else's state is never applied");
  polar.state = null;
  assert.equal((await call("/api/pro/restore", {}, { cookie: other })).body.pro, false, "never bought: nothing found, no error");
  // Manage: Polar's own page, for this account.
  r = await call("/api/pro/portal", {});
  assert.equal(r.body.url, "https://polar.example/portal/abc");
  assert.deepEqual(asked.pop().body, { external_customer_id: "u1", return_url: base + "/" });

  // Deleting the account ends the website purchase first, then everything goes.
  asked.length = 0;
  const del = new Request(base + "/api/account/delete", { method: "POST", headers: { origin: base, cookie: me } });
  await P.proBeforeDelete(del, env, new URL(del.url), { store, now, fetchFn });
  assert.deepEqual([asked[0].method, asked[0].url], ["DELETE", "https://api.polar.sh/v1/subscriptions/sub_4"]);
  await store.deleteUser("u1");
  assert.equal((await store.proOf("u1")).length, 0);

  // The account sheet: sells it on the website only, never inside the app; the app's calls; the route; what's kept.
  const acct = readFileSync(join(root, "public/account.js"), "utf8"), nat = readFileSync(join(root, "public/native.js"), "utf8"), app = readFileSync(join(root, "public/app.js"), "utf8");
  assert.ok(acct.includes("const IN_APP = !!window.__rmNative;") && acct.includes("if (IN_APP) return head + '<p class=\"ac-none\">Get Pro in the app"), "inside the app the sheet never sells");
  assert.ok(acct.includes('api("/api/pro/checkout", code ? { plan, code } : { plan })') && acct.includes('api("/api/pro/restore", {})') && acct.includes('api("/api/pro/portal", {})'));
  assert.ok(app.includes('q.has("pro")') && app.includes("m.fromLink(q.get(\"pro\"),q.get(\"code\"))") && acct.includes('if (pro === "done") return proDone();'), "back from checkout, the sheet asks for the purchase");
  assert.ok(!nat.includes("/api/pro/portal") && !nat.includes("/api/pro/checkout"), "the app never opens the website's checkout or its payment page");
  for (const f of ["async pro()", "async proApple(jws, move, renewal)", "async proRestore(jws, move, renewal)"]) assert.ok(nat.includes(f), "the app's " + f);
  const idx = readFileSync(join(root, "worker/index.js"), "utf8");
  assert.ok(idx.includes('url.pathname.startsWith("/api/pro/")') && idx.includes("proBeforeDelete(request, env, url)"));
  assert.ok(readFileSync(join(root, "worker/schema.sql"), "utf8").includes("CREATE TABLE IF NOT EXISTS pro ("));
  assert.ok(!firstVisit({ cache: true }).some(f => /^account\./.test(f)), "the app's first visit loads none of it");
});

test("remmynd Pro in the app: a purchase Apple signed links to the account, follows renewals and refunds, and belongs to one account", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { createPrivateKey, sign: ecSign } = await import("node:crypto");
  const P = await import("../worker/pro.js"), A = await import("../worker/apple.js");
  // A chain built like the App Store's (a P-384 root, a marked intermediate, a marked P-256 leaf), made here with openssl.
  const dir = mkdtempSync(join(tmpdir(), "rm-pro-"));
  const ssl = (...a) => execFileSync("openssl", a, { cwd: dir, stdio: ["ignore", "pipe", "ignore"] });
  let serial = 1;
  const cert = (name, curve, ca, ext, hash = "sha384") => {
    ssl("ecparam", "-name", curve, "-genkey", "-noout", "-out", name + ".key");
    if (!ca) return ssl("req", "-new", "-x509", "-key", name + ".key", "-subj", "/CN=" + name, "-days", "3650", "-" + hash, "-out", name + ".pem");
    ssl("req", "-new", "-key", name + ".key", "-subj", "/CN=" + name, "-out", name + ".csr");
    writeFileSync(join(dir, name + ".ext"), ext + "\n");
    ssl("x509", "-req", "-in", name + ".csr", "-CA", ca + ".pem", "-CAkey", ca + ".key", "-set_serial", String(serial++), "-days", "3650", "-" + hash, "-extfile", name + ".ext", "-out", name + ".pem");
  };
  cert("root", "secp384r1");
  cert("inter", "secp384r1", "root", "basicConstraints=critical,CA:TRUE\n1.2.840.113635.100.6.2.1=DER:0500");
  cert("leaf", "prime256v1", "inter", "1.2.840.113635.100.6.11.1=DER:0500");
  cert("xcode", "prime256v1");
  const der = n => ssl("x509", "-in", n + ".pem", "-outform", "DER");
  const rootSha256 = createHash("sha256").update(der("root")).digest("hex");
  const jws = (payload, chain = ["leaf", "inter", "root"], signer = "leaf") => {
    const h = Buffer.from(JSON.stringify({ alg: "ES256", x5c: chain.map(n => der(n).toString("base64")) })).toString("base64url"), b = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return h + "." + b + "." + ecSign("sha256", Buffer.from(h + "." + b), { key: createPrivateKey(readFileSync(join(dir, signer + ".key"))), dsaEncoding: "ieee-p1363" }).toString("base64url");
  };

  const store = memoryStore(), base = "https://remmynd.space", day = 864e5;
  // The certificates above start now, so this test's clock does too: a fixed date would one day fall before them.
  let now = Date.now() + 60000;
  const ana = proAccount(store, "ua", "ana@example.com", now), ben = proAccount(store, "ub", "ben@example.com", now), cy = proAccount(store, "uc", "cy@example.com", now);
  const tokenA = await P.appToken("ua");
  const env = { PRO_ON: "1", POLAR_ACCESS_TOKEN: "tok", POLAR_WEBHOOK_SECRET: "s", POLAR_PRODUCT_MONTHLY: "prod-m", POLAR_PRODUCT_YEARLY: "prod-y" };
  const tx = (o = {}) => ({ bundleId: "space.remmynd.app", environment: "Sandbox", productId: "space.remmynd.pro.yearly", transactionId: "t1", originalTransactionId: "o1",
    type: "Auto-Renewable Subscription", expiresDate: now + 365 * day, appAccountToken: tokenA, ...o });
  const call = async (path, body, { cookie = ana, e = env, host = base, root = rootSha256, method = body === undefined ? "GET" : "POST" } = {}) => {
    const req = new Request(host + path, { method, headers: { "content-type": "application/json", origin: host, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const res = await P.handlePro(req, e, new URL(req.url), { store, now, rootSha256: root || undefined, fetchFn: async () => Response.json({ detail: "Not found" }, { status: 404 }) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const notify = (type, txo, renewal, opt) => call("/api/pro/apple/notify", { signedPayload: jws({ notificationType: type, data: { bundleId: "space.remmynd.app", environment: "Sandbox",
    signedTransactionInfo: jws(tx(txo)), ...(renewal ? { signedRenewalInfo: jws(renewal) } : {}) } }) }, { cookie: "", ...opt });

  // Only what Apple signed, for this app and this product, counts.
  assert.equal((await call("/api/pro/apple", { jws: jws(tx()) }, { root: null })).status, 403, "Apple's own root is pinned: this test chain is refused without the override");
  assert.equal(A.APPLE_ROOT_G3_SHA256, "63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179");
  assert.equal((await call("/api/pro/apple", { jws: jws(tx({ bundleId: "com.other" })) })).status, 403);
  assert.equal((await call("/api/pro/apple", { jws: jws(tx({ productId: "space.remmynd.call.30" })) })).body.error, "That purchase isn't remmynd Pro.");
  assert.equal((await call("/api/pro/apple", { jws: jws(tx({ environment: "Xcode" })) })).status, 403, "test purchases never count on the live site");
  assert.equal((await call("/api/pro/apple", { jws: "abc.def" })).status, 403);
  assert.equal((await call("/api/pro/apple", {})).status, 400);
  assert.equal((await call("/api/pro/apple", { jws: jws(tx()) }, { cookie: "" })).status, 401, "signed in first: Pro belongs to the account");
  // A purchase read back long after it was signed still checks out: the certificates' dates are held to the day Apple
  // signed, which the purchase itself carries. Without that date, or with one from the future, today's date decides.
  const later = now + 3700 * day;
  assert.equal((await A.verifyTransaction(jws(tx({ signedDate: now })), { now: later, rootSha256 })).originalTransactionId, "o1");
  await assert.rejects(A.verifyTransaction(jws(tx()), { now: later, rootSha256 }), /expired/);
  await assert.rejects(A.verifyTransaction(jws(tx({ signedDate: later + day })), { now: later, rootSha256 }), /expired/);
  // Xcode's own test purchases (one certificate, signed on the Mac) only on a local dev server that asks for them.
  const xc = jws(tx({ environment: "Xcode", originalTransactionId: "x1" }), ["xcode"], "xcode");
  assert.equal((await call("/api/pro/apple", { jws: xc }, { e: { ...env, STOREKIT_TEST: "1" } })).status, 403);
  assert.equal((await call("/api/pro/apple", { jws: xc }, { e: { ...env, STOREKIT_TEST: "1" }, host: "http://localhost:8788", cookie: cy })).status, 200);
  store.t.pro.clear();

  // Linked: Pro on the account, with its trial and its date.
  let r = await call("/api/pro/apple", { jws: jws(tx({ offerType: 1, offerDiscountType: "FREE_TRIAL", expiresDate: now + 7 * day })) });
  assert.deepEqual([r.status, r.body.pro, r.body.source, r.body.plan, r.body.trial, r.body.until], [200, true, "apple", "yearly", true, now + 7 * day]);
  // Never twice: the website won't sell Pro to an account that has it through Apple.
  r = await call("/api/pro/checkout", { plan: "monthly" });
  assert.deepEqual([r.status, r.body.source], [409, "apple"]);
  assert.match(r.body.error, /through Apple/);

  // One purchase, one account. Someone else must ask to move it, and only once a week; its own account always gets it back.
  r = await call("/api/pro/apple", { jws: jws(tx()) }, { cookie: ben });
  assert.deepEqual([r.status, r.body.canMove, r.body.other], [409, true, "a•••@example.com"]);
  r = await call("/api/pro/apple", { jws: jws(tx()), move: true }, { cookie: ben });
  assert.deepEqual([r.status, r.body.pro], [200, true]);
  assert.equal((await call("/api/pro")).body.pro, false, "moved: off the first account");
  r = await call("/api/pro/apple", { jws: jws(tx()), move: true }, { cookie: cy });
  assert.deepEqual([r.status, r.body.canMove], [409, false], "not again within a week");
  r = await call("/api/pro/apple", { jws: jws(tx()) });
  assert.deepEqual([r.status, r.body.pro], [200, true], "the account it was bought under gets it back without asking");
  assert.equal((await call("/api/pro", undefined, { cookie: ben })).body.pro, false);

  // Apple's notices keep it right when the app is closed: a renewal, turning renewal off, the end.
  r = await notify("DID_RENEW", { transactionId: "t2", expiresDate: now + 730 * day });
  assert.deepEqual([r.status, r.body.ok], [200, true]);
  assert.equal((await call("/api/pro")).body.until, now + 730 * day);
  // A trial ends when its first paid period starts, on the plan that renewed. The trial's purchase sent again changes nothing.
  const fay = proAccount(store, "uf", "fay@example.com", now), tokenF = await P.appToken("uf");
  const trial = { originalTransactionId: "o7", transactionId: "t70", appAccountToken: tokenF, offerType: 1, offerDiscountType: "FREE_TRIAL", expiresDate: now + 7 * day };
  r = (await call("/api/pro/apple", { jws: jws(tx(trial)) }, { cookie: fay })).body;
  assert.deepEqual([r.pro, r.trial, r.plan, r.until], [true, true, "yearly", now + 7 * day]);
  await notify("DID_RENEW", { originalTransactionId: "o7", transactionId: "t71", appAccountToken: tokenF, productId: "space.remmynd.pro.monthly", expiresDate: now + 37 * day }, { autoRenewStatus: 1 });
  r = (await call("/api/pro", undefined, { cookie: fay })).body;
  assert.deepEqual([r.until, r.trial, r.plan], [now + 37 * day, false, "monthly"]);
  r = (await call("/api/pro/apple", { jws: jws(tx(trial)) }, { cookie: fay })).body;
  assert.deepEqual([r.until, r.trial, r.plan], [now + 37 * day, false, "monthly"]);
  await notify("DID_CHANGE_RENEWAL_STATUS", { transactionId: "t2", expiresDate: now + 730 * day }, { autoRenewStatus: 0 });
  assert.equal((await call("/api/pro")).body.renews, false);
  now += 730 * day + 1000;
  r = await call("/api/pro");
  assert.deepEqual([r.body.signedIn, r.body.pro], [true, false], "ended on its date, with no grace once renewal was off");
  await notify("SUBSCRIBED", { transactionId: "t3", expiresDate: now + 30 * day }, { autoRenewStatus: 1 });
  assert.deepEqual([(await call("/api/pro")).body.pro, (await call("/api/pro")).body.renews], [true, true], "subscribed again");
  // A payment that fails gets Apple's grace period, then our own three days.
  await notify("DID_FAIL_TO_RENEW", { transactionId: "t3", expiresDate: now + 30 * day }, { autoRenewStatus: 1, gracePeriodExpiresDate: now + 46 * day });
  assert.equal((await call("/api/pro")).body.until, now + 46 * day);
  // A refund ends it at once, and the purchase as it was before the refund never counts again.
  const before = jws(tx({ transactionId: "t3", expiresDate: now + 30 * day }));
  await notify("REFUND", { transactionId: "t3", expiresDate: now + 30 * day, revocationDate: now });
  assert.equal((await call("/api/pro")).body.pro, false);
  r = await call("/api/pro/apple", { jws: before });
  assert.deepEqual([r.status, r.body.pro], [200, false], "sent again after the refund: still off");
  // Apple takes the refund back: that period counts again, and only that one.
  await notify("REFUND_REVERSED", { transactionId: "t3", expiresDate: now + 30 * day }, { autoRenewStatus: 0 });
  r = (await call("/api/pro")).body;
  assert.deepEqual([r.pro, r.until, r.renews], [true, now + 30 * day, false]);
  await notify("REFUND", { transactionId: "t3", expiresDate: now + 30 * day, revocationDate: now });
  assert.equal((await call("/api/pro")).body.pro, false);
  // A notice about a purchase no account has linked changes nothing; one Apple didn't sign is refused.
  assert.equal((await notify("DID_RENEW", { originalTransactionId: "unknown" })).body.ignored, "not linked");
  assert.equal((await notify("DID_RENEW", {}, null, { root: null })).status, 403);
  assert.equal((await call("/api/pro/apple/notify", { nothing: 1 }, { cookie: "" })).status, 400);

  // Restore from the app: what Apple signed is linked, and the website's side is asked too. Either one is enough.
  r = await call("/api/pro/restore", { jws: jws(tx({ originalTransactionId: "o9", appAccountToken: undefined, productId: "space.remmynd.pro.monthly", expiresDate: now + 30 * day })) }, { cookie: cy });
  assert.deepEqual([r.status, r.body.pro, r.body.source, r.body.plan], [200, true, "apple", "monthly"]);
  r = await call("/api/pro/restore", { jws: jws(tx({ originalTransactionId: "o9", appAccountToken: undefined, productId: "space.remmynd.pro.monthly", expiresDate: now + 30 * day })) }, { cookie: ben });
  assert.deepEqual([r.status, r.body.canMove], [409, true], "someone else's purchase isn't restored onto another account without asking");

  // The app sends the renewal info Apple signed with the purchase, so a cancelled one reads "ends" from the first link,
  // and a failed payment's grace period counts, even if Apple's notice never arrived.
  const dee = proAccount(store, "ud", "dee@example.com", now), tokenD = await P.appToken("ud");
  const mine = o => tx({ originalTransactionId: "o5", transactionId: "t9", appAccountToken: tokenD, expiresDate: now + 30 * day, ...o });
  r = await call("/api/pro/apple", { jws: jws(mine()), renewal: jws({ originalTransactionId: "o5", autoRenewStatus: 0 }) }, { cookie: dee });
  assert.deepEqual([r.status, r.body.pro, r.body.renews], [200, true, false]);
  r = await call("/api/pro/apple", { jws: jws(mine()), renewal: jws({ originalTransactionId: "o5", autoRenewStatus: 1, gracePeriodExpiresDate: now + 36 * day }) }, { cookie: dee });
  assert.deepEqual([r.body.renews, r.body.until], [true, now + 36 * day]);
  // Renewal info for some other purchase, or not signed by Apple, is left out; the purchase itself still links.
  r = await call("/api/pro/apple", { jws: jws(mine()), renewal: jws({ originalTransactionId: "o1", autoRenewStatus: 0 }) }, { cookie: dee });
  assert.deepEqual([r.status, r.body.renews], [200, true]);
  r = await call("/api/pro/apple", { jws: jws(mine()), renewal: jws({ originalTransactionId: "o5", autoRenewStatus: 0 }, ["xcode"], "xcode") }, { cookie: dee });
  assert.deepEqual([r.status, r.body.renews], [200, true]);
  // A purchase that already ended, linked for the first time, isn't Pro: grace is for renewals that are late, not for this.
  const eve = proAccount(store, "ue", "eve@example.com", now);
  r = await call("/api/pro/apple", { jws: jws(tx({ originalTransactionId: "o6", appAccountToken: undefined, expiresDate: now - day })) }, { cookie: eve });
  assert.deepEqual([r.status, r.body.pro], [200, false]);
});

test("host pages: a handle, launches with a countdown, and a button that goes live on time", async () => {
  const H = await import("../worker/hosts.js");
  const store = memoryStore(), base = "https://remmynd.space", day = 864e5;
  let now = Date.parse("2026-11-16T17:00:00Z");
  const maya = proAccount(store, "um", "maya@example.com", now), sam = proAccount(store, "us", "sam@example.com", now);
  const call = async (path, body, { cookie = maya, origin = base, method = body === undefined ? "GET" : "POST" } = {}) => {
    const req = new Request(base + path, { method, headers: { "content-type": "application/json", origin, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const res = await H.handleHost(req, {}, new URL(req.url), { store, now });
    return { status: res.status, body: await res.json() };
  };
  const tpl = readFileSync(join(root, "public/at/index.html"), "utf8");
  const env = { ASSETS: { fetch: async () => new Response(tpl, { headers: { "content-security-policy": "default-src 'self'" } }) } };
  const view = async (path, d = {}) => { const res = await H.hostPageResponse(new Request(base + path), env, new URL(base + path), { store, now, counts: { ready: async () => {}, get: async () => 42 }, ...d }); return { status: res.status, html: res.status === 301 ? res.headers.get("location") : await res.text(), csp: res.headers.get("content-security-policy") }; };

  // Handles: the rules, the reserved words, one per person.
  assert.equal(H.handleProblem("ab"), "A handle is 3 to 30 letters, numbers, - or _, starting with a letter or number.");
  for (const h of ["admin", "api", "launch", "remmynd", "host"]) assert.match(H.handleProblem(h), /reserved/, h);
  assert.equal(H.handleProblem("maya-chen_2"), null);
  assert.deepEqual(await call("/api/host"), { status: 200, body: { signedIn: true, host: null, launches: [] } });
  assert.equal((await call("/api/host", undefined, { cookie: "" })).body.signedIn, false);
  assert.equal((await call("/api/host", { handle: "maya" }, { cookie: "" })).status, 401, "signed in first");
  assert.equal((await call("/api/host", { handle: "maya" }, { origin: "https://evil.example" })).status, 403, "this site only");
  assert.equal((await call("/api/host/launch", { title: "X", start: now + day })).body.error, "Claim your page first.");
  let r = await call("/api/host", { handle: "@Maya", name: "Maya Chen", bio: "Building Orbit.", link: "orbit.app" });
  assert.deepEqual(r.body.host, { handle: "maya", name: "Maya Chen", bio: "Building Orbit.", link: "https://orbit.app/", url: base + "/@maya", followers: 0, color: "" });
  assert.equal((await call("/api/host", { handle: "maya" }, { cookie: sam })).status, 409, "a handle is one person's");
  assert.equal((await call("/api/host", { handle: "maya", link: "javascript:alert(1)" })).status, 400, "a link is a web address");

  // Launches: checked, given a slug, theirs only.
  const start = Date.parse("2026-11-26T00:30:00Z"); // Wed Nov 25, 7:30 PM in New York
  r = await call("/api/host/launch", { title: "Orbit on Product Hunt", start, tz: "America/New_York", dest: "producthunt.com/posts/orbit", count: true });
  assert.equal(r.status, 200);
  const l = r.body.launches[0];
  assert.deepEqual([l.slug, l.url, l.dest, l.destName, l.count, l.dur], ["orbit-on-product-hunt", base + "/@maya/orbit-on-product-hunt", "https://producthunt.com/posts/orbit", "Product Hunt", true, 60]);
  assert.match(l.link, /^https:\/\/remmynd\.space\/r\//, "Remind me is an ordinary shared link");
  assert.deepEqual(R.decode(l.link), { ...R.decode(l.link), title: "Orbit on Product Hunt", host: "Maya Chen", location: "https://producthunt.com/posts/orbit", timeZone: "America/New_York" });
  assert.equal((await call("/api/host/launch", { title: "Orbit on Product Hunt", start: start + day, tz: "America/New_York" })).body.launches[1].slug, "orbit-on-product-hunt-2", "slugs don't collide");
  for (const [bad, why] of [[{ title: "", start }, /title/], [{ title: "X", start: "soon" }, /date/], [{ title: "X", start, dest: "javascript:alert(1)" }, /web address/], [{ title: "X", start, dur: 5000 }, /24 hours/]])
    assert.match((await call("/api/host/launch", bad)).body.error, why);
  proAccount(store, "us", "sam@example.com", now);
  await call("/api/host", { handle: "sam" }, { cookie: sam });
  assert.equal((await call("/api/host/launch", { id: l.id, title: "Mine now", start }, { cookie: sam })).status, 404, "nobody else can change it");
  assert.equal((await call("/api/host/launch/delete", { id: l.id }, { cookie: sam })).status, 404, "or delete it");
  r = await call("/api/host/launch", { id: l.id, title: "Orbit 1.0 on Product Hunt", start, tz: "America/New_York", dest: "producthunt.com/posts/orbit", count: true });
  assert.deepEqual([r.body.launches[0].title, r.body.launches[0].slug], ["Orbit 1.0 on Product Hunt", "orbit-on-product-hunt"], "a change keeps its address");

  // The launch page: drawn on the server, in the launch's own zone, with the preview tags.
  let p = await view("/@maya/orbit-on-product-hunt");
  assert.equal(p.status, 200);
  assert.equal(p.csp, "default-src 'self'", "the site's security headers carry over");
  assert.match(p.html, /<title>Orbit 1\.0 on Product Hunt by Maya Chen<\/title>/);
  assert.match(p.html, /<meta property="og:description" content="Wed, Nov 25 · 7:30 PM EST\. Tap Remind me so you don&#39;t miss it\.">/);
  assert.match(p.html, /<link rel="canonical" href="https:\/\/remmynd\.space\/@maya\/orbit-on-product-hunt">/);
  assert.match(p.html, /data-phase="before"/);
  assert.match(p.html, /<b data-u="d">9<\/b>.*<b data-u="h">07<\/b>.*<b data-u="m">30<\/b>.*<b data-u="s">00<\/b>/s, "9 days, 7 hours and 30 minutes to go");
  assert.match(p.html, /<span class="p-before">Go to Product Hunt<\/span><span class="p-live">It's live: go now<\/span>/);
  assert.match(p.html, /<b>42<\/b> people will be reminded/, "the count, when the host turned it on");
  assert.match(p.html, /href="\/ics\?d=[A-Za-z0-9_-]+"/);
  // Live from the start, ended after; the server says so before any script runs.
  now = start + 60e3;
  p = await view("/@maya/orbit-on-product-hunt");
  assert.match(p.html, /data-phase="live"/);
  assert.match(p.html, /content="Live now\. /);
  now = start + 61 * 60e3;
  assert.match((await view("/@maya/orbit-on-product-hunt")).html, /data-phase="ended"/);
  now = Date.parse("2026-11-16T17:00:00Z");

  // The host's page: the next launch with its clock, then the rest.
  p = await view("/@maya");
  assert.match(p.html, /<h1>Maya Chen<\/h1><p class="at-handle">@maya<\/p><p class="at-bio">Building Orbit\.<\/p>/);
  assert.match(p.html, /id="at-next">Next<\/h2><article class="at-launch"/);
  assert.match(p.html, /Coming up/);
  // Text is text: nothing a host types becomes markup.
  await call("/api/host", { handle: "maya", name: "<script>alert(1)</script>", bio: '"><img src=x onerror=alert(1)>' });
  p = await view("/@maya");
  assert.ok(!p.html.includes("<script>alert(1)") && !p.html.includes("<img src=x"), "escaped");
  assert.match(p.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  // Addresses: one spelling, and a real 404 for what isn't there.
  assert.deepEqual([(await view("/@MAYA")).status, (await view("/@MAYA")).html], [301, base + "/@maya"]);
  assert.equal((await view("/@maya/nope")).status, 404);
  assert.equal((await view("/@nobody")).status, 404);
  assert.equal((await view("/@a")).status, 404);
  assert.equal((await view("/@maya/x/y")).status, 404);
  // Cancelling an upcoming launch: its page says so; deleting the account takes everything.
  await call("/api/host/launch/delete", { id: l.id });
  p = await view("/@maya/orbit-on-product-hunt");
  assert.equal(p.status, 410);
  assert.match(p.html, /Orbit 1\.0 on Product Hunt was cancelled/);
  assert.ok(readFileSync(join(root, "worker/account.js"), "utf8").includes('"pro", "hosts", "launches", "launches_gone", "follows", "follow_mails"]'));

  // The helpers.
  assert.equal(H.safeLink("producthunt.com/posts/x"), "https://producthunt.com/posts/x");
  for (const bad of ["javascript:alert(1)", "data:text/html,x", "ftp://x.com", "https://user:pw@x.com", "localhost"]) assert.equal(H.safeLink(bad), null, bad);
  assert.equal(H.safeLink(""), "");
  assert.deepEqual(["apps.apple.com/app/x", "youtu.be/x", "lu.ma/x", "example.org/x"].map(u => H.destName("https://" + u)), ["the App Store", "YouTube", "Luma", "example.org"]);
  assert.equal(H.whenText(Date.parse("2027-01-08T15:00:00Z"), "America/Los_Angeles", now), "Fri, Jan 8, 2027 · 7:00 AM PST", "another year says so");
  assert.equal(H.slugFor("Café Launch!!", new Set()), "cafe-launch");
  assert.deepEqual(H.clockParts(90061000), { d: 1, h: 1, m: 1, s: 1 });
});

test("host pages on the website: the template, the clock, Your page, and the way in", () => {
  const at = readFileSync(join(root, "public/at.js"), "utf8"), host = readFileSync(join(root, "public/host.js"), "utf8"), idx = readFileSync(join(root, "worker/index.js"), "utf8");
  assert.ok(idx.includes('url.pathname.startsWith("/@")') && idx.includes('url.pathname === "/api/host" || url.pathname.startsWith("/api/host/")'));
  assert.ok(idx.includes('if (url.pathname === "/at" || url.pathname === "/at/")'), "the bare template isn't a page");
  assert.match(readFileSync(join(root, "public/at/index.html"), "utf8"), /<section class="sec at-wrap" id="at">[\s\S]*<\/section>\s*<\/main>/, "the part the Worker fills");
  assert.ok(at.includes('el.dataset.phase = phase') && at.includes('"Live now"'), "the clock turns to Live now at the start without a reload");
  assert.ok(!/fetch\(/.test(at.slice(0, at.indexOf("/* Follow"))), "the page's clock asks nothing of anyone");
  assert.ok(host.includes('api("/api/host/launch"') && host.includes('import("/account.js").then(m => m.open())'));
  assert.ok(!/confirm\(|alert\(|prompt\(/.test(host + at), "no browser pop-ups: delete asks twice in the page");
  assert.ok(readFileSync(join(root, "public/account.js"), "utf8").includes('<a class="btn ac-wide" href="/host">Open your page</a>'));
  assert.ok(readFileSync(join(root, "public/launch/index.html"), "utf8").includes('<a href="/host">Put it on your page</a>'));
  assert.ok(readFileSync(join(root, "public/privacy/index.html"), "utf8").includes("are public at remmynd.space/@your-handle"));
});

test("savers follow a change: a launch moved, renamed or cancelled reaches everyone who saved it", async () => {
  const H = await import("../worker/hosts.js"), C = await import("../worker/count.js");
  const store = memoryStore(), base = "https://remmynd.space", day = 864e5;
  let now = Date.parse("2026-11-16T17:00:00Z");
  const maya = proAccount(store, "um", "maya@example.com", now), lee = proAccount(store, "ul", "lee@example.com", now);
  const call = async (path, body, { cookie = maya } = {}) => {
    const req = new Request(base + path, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", origin: base, cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const res = await H.handleHost(req, {}, new URL(req.url), { store, now });
    return res.json();
  };
  const state = async ids => (await (await H.launchStateResponse(new Request(base + "/api/launch?ids=" + ids), {}, new URL(base + "/api/launch?ids=" + ids), { store })).json()).launches;
  await call("/api/host", { handle: "maya", name: "Maya Chen" });
  const start = Date.parse("2026-11-26T00:30:00Z");
  let r = await call("/api/host/launch", { title: "Orbit launch", start, tz: "America/New_York", dest: "producthunt.com/posts/orbit", count: true });
  const l = r.launches[0];

  // The link carries the launch, and the library reads it back.
  assert.equal(R.decode(l.link).launch, l.id);
  assert.equal(R.decode(R.createLink({ title: "X", start: "2026-12-01T10:00:00Z", launch: "bad id!" })).launch, undefined, "only a real launch id");
  // The count follows the launch, not the words of its link.
  const moved = R.createLink({ ...R.decode(l.link), start: new Date(start + day) });
  assert.equal(await C.countKey(l.link.split("/r/")[1]), await C.countKey(moved.split("/r/")[1]));
  assert.notEqual(await C.countKey(R.createLink({ title: "Plain", start: new Date(start) }).split("/r/")[1]), await C.countKey(R.createLink({ title: "Plain", start: new Date(start + day) }).split("/r/")[1]));

  // The public answer: what it is now. It names no one and can be cached.
  let s = await state(l.id + ",nonsense!,ZZZZZZZZZZZZ");
  assert.deepEqual(Object.keys(s), [l.id]);
  assert.equal((await H.launchStateResponse(new Request(base + "/api/launch?ids=" + l.id), {}, new URL(base + "/api/launch?ids=" + l.id), { store })).headers.get("cache-control"), "no-store", "a woken device sees the change, not an old answer");
  assert.deepEqual([s[l.id].title, s[l.id].start, s[l.id].dest], ["Orbit launch", start, "https://producthunt.com/posts/orbit"]);

  // Someone saved it: a web device's alerts for it (worker/push.js keeps only which launch) and a signed-in copy with emails.
  store.t.pings = new Map([["p1", { at: start - 3600e3 }], ["p2", { at: start }]]);
  store.t.pingLaunch = new Map([["p1", l.id], ["p2", l.id]]);
  const rec = { rkey: "k1", title: "Orbit launch", start, dur: 60, place: l.dest, share: l.link, state: "held", launch: l.id };
  await store.putItems("ul", [{ kind: "reminder", key: "r:k1", data: JSON.stringify(rec), deleted: false, updated: now }]);
  await store.setMails("ul", "r:k1", [{ id: "m1", kind: "before", at: start - 3600e3 }]);

  // Renaming the host's own profile changes nothing for savers; moving the launch does.
  now += 60e3;
  r = await call("/api/host/launch", { id: l.id, title: "Orbit launch", start: start + day, tz: "America/New_York", dest: "producthunt.com/posts/orbit", count: true });
  assert.equal(r.followed, true);
  assert.deepEqual([...store.t.pings.values()].map(p => p.at), [now, now], "every device holding it is pinged now, to check");
  const copy = JSON.parse([...store.t.items.values()].find(x => x.key === "r:k1").data);
  assert.deepEqual([copy.start, copy.movedFrom, R.decode(copy.share).start.getTime()], [start + day, start, start + day], "the synced copy moved, its link too");
  assert.deepEqual([...store.t.mails.values()].filter(m => m.user_id === "ul").map(m => m.at).sort(), [start + day - 3600e3, start + day], "its emails moved");
  s = await state(l.id);
  assert.equal(s[l.id].start, start + day);
  // Saving with nothing a saver relies on changed doesn't ping anyone.
  r = await call("/api/host/launch", { id: l.id, title: "Orbit launch", start: start + day, tz: "America/New_York", dest: "producthunt.com/posts/orbit", count: false });
  assert.equal(r.followed, false);

  // Cancelled: savers hear it, their copies are dropped and their emails stop.
  now += 60e3;
  await call("/api/host/launch/delete", { id: l.id });
  s = await state(l.id);
  assert.deepEqual([s[l.id].cancelled, s[l.id].title], [true, "Orbit launch"]);
  assert.equal(JSON.parse([...store.t.items.values()].find(x => x.key === "r:k1").data).state, "dropped");
  assert.equal([...store.t.mails.values()].filter(m => m.user_id === "ul").length, 0);
  assert.ok(lee);
});

test("savers follow a change on the device: alerts move with the launch, the device says so once", async () => {
  const vm = await import("node:vm");
  const day = 864e5, now = Date.parse("2026-11-16T17:00:00Z"), start = Date.parse("2026-11-26T00:30:00Z");
  const stores = { reminders: new Map([["k1", { rkey: "k1", title: "Orbit launch", start, dur: 60, place: "https://ph.com/a", share: "https://remmynd.space/r/old", state: "held", launch: "L1234567" }],
    ["k2", { rkey: "k2", title: "Gala", start, dur: 60, state: "held", launch: "L7654321" }], ["k3", { rkey: "k3", title: "Not a launch", start, state: "held" }]]) };
  const DB = { getAll: async st => [...stores[st].values()].map(v => ({ ...v })), put: async (st, v) => { stores[st].set(v.rkey, { ...v }); } };
  const asked = [];
  const ctx = { self: { remmyndDB: DB }, Intl, Date, Promise, Set,
    fetch: async url => { asked.push(url); return { ok: true, json: async () => ({ launches: { L1234567: { title: "Orbit launch", start: start + day, dur: 60, dest: "https://ph.com/a", link: "https://remmynd.space/r/new", ver: 2 }, L7654321: { cancelled: true, title: "Gala" } } }) }; } };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(join(root, "public/follow.js"), "utf8"), ctx);
  const moves = [], drops = [];
  const changes = JSON.parse(JSON.stringify(await ctx.self.remmyndFollow.check({ now, move: (r, dt) => moves.push([r.rkey, dt, r.share]), drop: r => drops.push(r.rkey) })));
  assert.deepEqual(asked, ["/api/launch?ids=L1234567,L7654321"], "only the launches held here, by id");
  assert.deepEqual(moves, [["k1", day, "https://remmynd.space/r/new"]]);
  assert.deepEqual(drops, ["k2"]);
  assert.deepEqual(changes.map(c => c.kind), ["moved", "cancelled"]);
  assert.deepEqual([stores.reminders.get("k1").start, stores.reminders.get("k1").movedFrom], [start + day, start]);
  assert.equal(stores.reminders.get("k2").state, "dropped");
  assert.match(ctx.self.remmyndFollow.words(changes[0]).title, /^Moved: Orbit launch$/);
  assert.equal(ctx.self.remmyndFollow.words(changes[1]).title, "Cancelled: Gala");
  // Asked again with nothing new: nothing moves twice.
  moves.length = 0;
  assert.deepEqual((await ctx.self.remmyndFollow.check({ now, move: (r, dt) => moves.push(dt) })).length, 0);

  const push = readFileSync(join(root, "public/push.js"), "utf8"), sw = readFileSync(join(root, "public/sw.js"), "utf8"), app = readFileSync(join(root, "public/app.js"), "utf8"), wp = readFileSync(join(root, "worker/push.js"), "utf8");
  assert.ok(push.includes("...(a.launch ? { launch: a.launch } : {})") && wp.includes("INSERT OR REPLACE INTO ping_launch (id, launch)"), "a launch's alerts say which launch, and only that");
  assert.ok(push.includes("async function move(rec, delta)") && push.includes("window.__rmPush = { remind, renderRow, cancel, replan, setNudge, move,"));
  assert.ok(sw.includes('importScripts("/db.js", "/follow.js")') && sw.includes("await showDue(changes.length + notes.length + rooms.length > 0);"), "the service worker follows first, and says what changed instead of the generic line");
  assert.ok(app.includes("...(c.r.u?{launch:c.r.u}:{})") && app.includes("'<span class=\"li-chip\">Moved</span>'") && app.includes("function checkLaunch(r)"));
  assert.ok(readFileSync(join(root, "public/native.js"), "utf8").includes("movedFrom: x.movedFrom || null"));
});

test("follow: a phone or an account follows a host, hears each launch once, and gets one email when they asked", async () => {
  const H = await import("../worker/hosts.js"), F = await import("../worker/follows.js");
  const store = memoryStore(), base = "https://remmynd.space", day = 864e5;
  let now = Date.parse("2026-11-16T17:00:00Z");
  const maya = proAccount(store, "um", "maya@example.com", now), lee = proAccount(store, "user-lee-0001", "lee@example.com", now);
  const phone = "https://fcm.googleapis.com/fcm/send/phone-one", other = "https://fcm.googleapis.com/fcm/send/phone-two";
  const host = async (path, body) => {
    const req = new Request(base + path, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", origin: base, cookie: maya }, body: body === undefined ? undefined : JSON.stringify(body) });
    return (await H.handleHost(req, {}, new URL(req.url), { store, now })).json();
  };
  const follow = async (path, body, { cookie = "", origin = base, method = body === undefined ? "GET" : "POST" } = {}) => {
    const req = new Request(base + path, { method, headers: { "content-type": "application/json", origin, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const res = await F.handleFollow(req, {}, new URL(req.url), { store, now });
    return { status: res.status, type: res.headers.get("content-type"), body: res.headers.get("content-type").includes("json") ? await res.json() : await res.text() };
  };
  await host("/api/host", { handle: "maya", name: "Maya Chen" });

  // Following: a phone with notifications, or a signed-in account. Never your own page, never from another site.
  assert.deepEqual(await follow("/api/follow", { handle: "maya" }), { status: 400, type: "application/json", body: { error: "Turn on notifications, or sign in, to follow.", need: "signin" } }, "notifications or sign-in first");
  assert.equal((await follow("/api/follow", { handle: "nobody" , endpoint: phone })).status, 404);
  assert.equal((await follow("/api/follow", { handle: "maya", endpoint: phone }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await follow("/api/follow", { handle: "maya" }, { cookie: maya })).body.error, "That's your own page.");
  assert.equal((await follow("/api/follow", { handle: "maya", endpoint: "https://evil.example/push" })).status, 400, "only real push services");
  let r = await follow("/api/follow", { handle: "@Maya", endpoint: phone });
  assert.deepEqual(r.body, { following: true, email: false, signedIn: false, count: 1 });
  r = await follow("/api/follow", { handle: "maya", endpoint: other, email: true }, { cookie: lee });
  assert.deepEqual(r.body, { following: true, email: true, signedIn: true, count: 3 }, "the account and its phone");
  assert.equal((await follow("/api/follow", { handle: "maya", endpoint: phone })).body.count, 3, "following twice is still once");
  const ana = proAccount(store, "user-ana-0001", "ana@example.com", now);
  assert.deepEqual((await follow("/api/follow", { handle: "maya" }, { cookie: ana })).body, { following: true, email: true, signedIn: true, count: 4 }, "no notifications here: email is how they'll hear");
  assert.equal((await follow("/api/follow", { handle: "maya", email: false }, { cookie: ana })).body.email, false, "unless they say no");
  await follow("/api/unfollow", { handle: "maya" }, { cookie: ana });

  // State: per device and account, with a count anyone can see.
  r = await follow("/api/follow/state", { handles: ["maya", "nobody", "<x>"], endpoint: phone });
  assert.deepEqual(r.body, { signedIn: false, hosts: { maya: { following: true, email: false, count: 3 } } });
  r = await follow("/api/follow/state", { handles: ["maya"] }, { cookie: lee });
  assert.deepEqual(r.body.hosts.maya, { following: true, email: true, count: 3 });
  assert.deepEqual((await follow("/api/follow/state", { handles: ["maya"] })).body.hosts.maya, { following: false, email: false, count: 3 });
  assert.deepEqual((await follow("/api/follow/state", { handles: ["maya"] }, { cookie: maya })).body.hosts.maya, { following: false, email: false, count: 3, own: true }, "the host's own page says so");

  // The host sees how many, never who.
  const mine = await host("/api/host");
  assert.equal(mine.host.followers, 3);
  assert.doesNotMatch(JSON.stringify(mine), /lee@|fcm\.googleapis|user-lee/);

  // Publishing tells every following phone, and queues one email for the account that asked.
  const start = Date.parse("2026-11-26T00:30:00Z");
  r = await host("/api/host/launch", { title: "Orbit launch", start, tz: "America/New_York", dest: "producthunt.com/posts/orbit" });
  assert.equal(r.told, 3, "two phones and one email");
  const l = r.launches[0];
  assert.equal(store.t.followMsgs.size, 2);
  assert.equal(store.t.followMails.size, 1);
  assert.equal([...store.t.pings.values()].filter(p => p.endpoint === phone).length, 1, "the phone is woken");
  assert.equal((await host("/api/host/launch", { id: l.id, title: "Orbit launch!", start, tz: "America/New_York", dest: "producthunt.com/posts/orbit" })).told, 0, "an edit isn't a new announcement");

  // The inbox: only this phone's notes, once.
  r = await follow("/api/follow/inbox", { endpoint: phone });
  assert.deepEqual(r.body.notes, [{ title: "Maya Chen announced Orbit launch!", body: r.body.notes[0].body, url: base + "/@maya/" + l.slug, tag: "announce:" + l.id }]);
  assert.match(r.body.notes[0].body, /Nov 25.*Tap to see it and get reminded\.$/);
  assert.deepEqual((await follow("/api/follow/inbox", { endpoint: phone })).body.notes, [], "read once, then gone");
  assert.equal((await follow("/api/follow/inbox", { endpoint: other })).body.notes.length, 1, "the other phone still has its own");
  assert.deepEqual((await follow("/api/follow/inbox", {})).body.notes, []);

  // The email: sent once, about the launch as it is, with a stop link that works without signing in.
  const sent = [];
  const mailer = async m => { sent.push(m); return 200; };
  assert.deepEqual(await F.sendFollowMails({}, now, { store, mailer }), { sent: 1 });
  assert.deepEqual(await F.sendFollowMails({}, now, { store, mailer }), { sent: 0 }, "once");
  assert.equal(sent[0].to, "lee@example.com");
  assert.equal(sent[0].subject, "Maya Chen announced Orbit launch!");
  assert.match(sent[0].text, /remmynd\.space\/@maya\//);
  const stop = sent[0].headers["List-Unsubscribe"].slice(1, -1);
  assert.match(sent[0].html, new RegExp(stop.replace(/[.?&]/g, "\\$&").replace(/&/g, "&amp;")));
  r = await follow(stop.replace(base, ""));
  assert.match(r.type, /text\/html/);
  assert.match(r.body, /No more emails from Maya Chen/);
  assert.equal((await follow("/api/follow/state", { handles: ["maya"] }, { cookie: lee })).body.hosts.maya.email, false);
  assert.equal((await follow("/api/follow/state", { handles: ["maya"] }, { cookie: lee })).body.hosts.maya.following, true, "still following");
  await follow("/api/follow/stop?u=user-lee-0001&h=maya&t=wrong");
  // A busy mail service: kept for the next minute, not dropped.
  await F.tellFollowers(store, { user_id: "um" }, l, "announce", now);
  await follow("/api/follow", { handle: "maya", email: true }, { cookie: lee });
  await F.tellFollowers(store, { user_id: "um" }, l, "announce", now);
  assert.deepEqual(await F.sendFollowMails({}, now, { store, mailer: async () => 429 }), { sent: 0 });
  assert.equal(store.t.followMails.size, 1);
  assert.equal(F.followMail({ handle: "maya" }, { title: "<b>X</b>", start, tz: "UTC" }, base + "/@maya/x", base + "/stop", now).html.includes("<b>X</b>"), false, "escaped");
  store.t.followMails.clear();

  // The feed: what's coming from these hosts, public, ended launches left out.
  r = await follow("/api/follow/feed?handles=maya,nobody,%3Cx%3E");
  assert.deepEqual(r.body.launches.map(x => [x.id, x.host, x.title, x.start, x.url]), [[l.id, "Maya Chen", "Orbit launch!", start, base + "/@maya/" + l.slug]]);
  assert.deepEqual((await follow("/api/follow/feed")).body.launches, []);
  // The iPhone app: a host's page as data, and which hosts this account follows.
  r = await follow("/api/follow/host?handle=%40Maya");
  assert.equal(r.body.host.name, "Maya Chen");
  assert.equal(r.body.host.url, base + "/@maya");
  assert.equal(typeof r.body.host.followers, "number");
  assert.deepEqual(r.body.launches.map(x => [x.id, x.title, x.start, x.live]), [[l.id, "Orbit launch!", start, false]]);
  assert.equal((await follow("/api/follow/host?handle=nobody")).status, 404);
  assert.equal((await follow("/api/follow/host?handle=%3Cx%3E")).status, 404);
  assert.deepEqual((await follow("/api/follow/mine", {}, { cookie: lee })).body.handles, ["maya"]);
  assert.deepEqual((await follow("/api/follow/mine", {})).body.handles, [], "nobody, nothing");
  assert.deepEqual((await follow("/api/follow/mine", { endpoint: phone })).body.handles, ["maya"], "a phone that follows");

  // Going live: told once at the start, to the phones, never by email.
  store.t.followMsgs.clear();
  assert.deepEqual(await F.followLive({}, start - 60e3, { store }), { live: 0 });
  assert.deepEqual(await F.followLive({}, start + 60e3, { store }), { live: 1 });
  assert.deepEqual(await F.followLive({}, start + 120e3, { store }), { live: 0 }, "once");
  assert.equal(store.t.followMails.size, 0);
  now = start + 120e3;
  r = await follow("/api/follow/inbox", { endpoint: phone });
  assert.deepEqual(r.body.notes, [{ title: "Orbit launch! is live now", body: "Maya Chen's launch just started. Tap to go.", url: "https://producthunt.com/posts/orbit", tag: "live:" + l.id }]);
  assert.equal((await follow("/api/follow/feed?handles=maya")).body.launches.length, 1, "live is still coming up");
  now = start + 2 * day;
  assert.deepEqual((await follow("/api/follow/feed?handles=maya")).body.launches, [], "ended");
  assert.equal(F.MAX_REACH, 5000);

  // Unfollowing: the phone and the account, each on its own.
  r = await follow("/api/unfollow", { handle: "maya", endpoint: phone });
  assert.deepEqual(r.body, { following: false, count: 2 });
  r = await follow("/api/unfollow", { handle: "maya", endpoint: other }, { cookie: lee });
  assert.deepEqual(r.body, { following: false, count: 0 });
  assert.equal((await follow("/api/follow/state", {})).status, 200);
  assert.equal((await follow("/api/follow", undefined)).status, 405);
});

function memoryChat() {
  const t = { rooms: new Map(), msgs: [], people: [], inbox: new Map(), gone: new Map(), pings: [], files: [], uploads: new Map(), reports: [] };
  const wipe = id => { t.files = t.files.filter(f => f.room !== id); t.rooms.delete(id); t.msgs = t.msgs.filter(m => m.room !== id); t.people = t.people.filter(p => p.room !== id); for (const k of [...t.inbox.keys()]) if (k.endsWith("|" + id)) t.inbox.delete(k); };
  return { t,
    ready: async () => {},
    room: async id => t.rooms.get(id) || null,
    isGone: async id => t.gone.has(id),
    report: async r => { t.reports.push({ ...r }); },
    reportsToday: async (room, since) => t.reports.filter(r => r.room === room && r.created > since).length,
    makeRoom: async (id, ends, now) => { if (!t.rooms.has(id)) t.rooms.set(id, { id, ends, created: now }); },
    count: async id => t.msgs.filter(m => m.room === id).length,
    people: async id => t.people.filter(p => p.room === id).map(p => ({ me: p.me, endpoint: p.endpoint })),
    join: async (id, me) => { if (!t.people.some(p => p.room === id && p.me === me)) t.people.push({ room: id, me, endpoint: null }); },
    watch: async (id, me, e) => { for (const p of t.people) { if (p.room === id && p.endpoint === e) p.endpoint = null; if (p.room === id && p.me === me) p.endpoint = e; } },
    unwatch: async (id, me) => { for (const p of t.people) if (p.room === id && p.me === me) p.endpoint = null; },
    add: async (m, tell, now) => { t.msgs.push({ ...m }); for (const e of tell) { const k = e + "|" + m.room, x = t.inbox.get(k); t.inbox.set(k, { room: m.room, n: (x ? x.n : 0) + 1 }); t.pings.push({ endpoint: e, at: now }); } },
    since: async (id, at) => t.msgs.filter(m => m.room === id && m.at > at).map(({ id, me, at, body }) => ({ id, me, at, body })),
    takeInbox: async e => { const r = [...t.inbox.entries()].filter(([k]) => k.startsWith(e + "|")); for (const [k] of r) t.inbox.delete(k); return r.map(([, v]) => v); },
    fileCount: async id => t.files.filter(f => f.room === id).length,
    file: async (id, fid) => t.files.find(f => f.room === id && f.id === fid) || null,
    fileIds: async id => t.files.filter(f => f.room === id).map(f => f.id),
    addFile: async f => { t.files.push({ ...f }); },
    upload: async (u, day) => { const k = u + "|" + day, n = (t.uploads.get(k) || 0) + 1; t.uploads.set(k, n); return n; },
    end: async (id, until) => { wipe(id); t.gone.set(id, until); },
    clean: async now => { const old = [...t.rooms.values()].filter(r => r.ends < now - 864e5), files = t.files.filter(f => old.some(r => r.id === f.room)).map(f => f.room + "/" + f.id);
      for (const r of old) { wipe(r.id); t.gone.set(r.id, now + 30 * 864e5); } for (const [k, u] of t.gone) if (u < now) t.gone.delete(k); return { rooms: old.map(r => r.id), files }; }
  };
}

test("vanishing chat: scrambled on the device, one small room per reminder, gone a day after it ends", async () => {
  const C = await import("../worker/chat.js");
  const { mkdtempSync, writeFileSync } = await import("node:fs"), { tmpdir } = await import("node:os"), { pathToFileURL } = await import("node:url");
  const dir = mkdtempSync(join(tmpdir(), "rm-chat-"));
  writeFileSync(join(dir, "chat.mjs"), readFileSync(join(root, "public/chat.js"), "utf8").replace('from "/remmynd.js"', "from " + JSON.stringify(pathToFileURL(join(root, "lib/remmynd.js")).href)));
  const W = await import(pathToFileURL(join(dir, "chat.mjs")).href);

  // On the device: the room and key come from the link's secret; the words are scrambled; a wrong key reads nothing.
  const a = await W.derive("k:AAAAAAAAAAAAAAAAAAAAAA"), b = await W.derive("k:AAAAAAAAAAAAAAAAAAAAAA"), other = await W.derive("k:BBBBBBBBBBBBBBBBBBBBBB");
  assert.equal(a.room, b.room);
  assert.match(a.room, /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual(a.room, other.room);
  assert.ok(!a.room.includes("AAAA"), "the room id gives nothing away");
  const sealed = await W.seal(a.key, { n: "Sam", t: "Bring the charger Fri 6pm" });
  assert.match(sealed, /^[A-Za-z0-9_-]+$/);
  assert.ok(!sealed.includes("charger") && !Buffer.from(sealed.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("latin1").includes("charger"), "scrambled");
  assert.deepEqual(await W.unseal(b.key, sealed), { n: "Sam", t: "Bring the charger Fri 6pm" });
  assert.equal(await W.unseal(other.key, sealed), null);
  assert.equal(await W.unseal(a.key, "garbage"), null);
  // The secret: a private link is its own; a shared link gets #k= when a chat starts. Either way it stays after the #.
  const priv = W.secretOf("https://remmynd.space/#eyJ0IjoiWCJ9", true, "", null);
  assert.deepEqual(priv, { secret: "eyJ0IjoiWCJ9", link: "https://remmynd.space/?chat=1#eyJ0IjoiWCJ9" });
  assert.equal(W.secretOf("https://remmynd.space/r/eyJ0", false, "", null), null, "a shared link has no chat until someone starts one");
  const shared = W.secretOf("https://remmynd.space/r/eyJ0", false, "#k=CCCCCCCCCCCCCCCCCCCCCC", null);
  assert.equal(shared.link, "https://remmynd.space/r/eyJ0?chat=1#k=CCCCCCCCCCCCCCCCCCCCCC");
  assert.equal(new URL(shared.link).hash, "#k=CCCCCCCCCCCCCCCCCCCCCC", "the key is in the part browsers never send");
  assert.equal(W.secretOf("https://remmynd.space/r/eyJ0", false, "#k=short", "DDDDDDDDDDDDDDDDDDDDDD").k, "DDDDDDDDDDDDDDDDDDDDDD", "the starter's device remembers its key");
  const src = readFileSync(join(root, "public/chat.js"), "utf8");
  assert.doesNotMatch(src.replace(/\/\*[\s\S]*?\*\//g, ""), /secret[^;]*fetch|post\([^)]*secret|post\([^)]*\bk\b/, "the secret is never sent");

  // On the server.
  const store = memoryChat(), base = "https://remmynd.space";
  let now = Date.parse("2026-11-16T17:00:00Z");
  const ends = now + 3 * 3600e3, room = a.room, day = 864e5;
  const call = async (path, body, { origin = base, method = "POST" } = {}) => {
    const req = new Request(base + path, { method, headers: { "content-type": "application/json", origin }, body: method === "POST" ? JSON.stringify(body || {}) : undefined });
    const res = await C.handleChat(req, {}, new URL(req.url), { store, now });
    return { status: res.status, body: await res.json() };
  };
  const phoneA = "https://fcm.googleapis.com/fcm/send/a", phoneB = "https://fcm.googleapis.com/fcm/send/b";
  assert.equal((await call("/api/chat/" + room + "/read", {}, { method: "GET" })).status, 405);
  assert.equal((await call("/api/chat/" + room + "/read", {}, { origin: "https://evil.example" })).status, 403);
  assert.equal((await call("/api/chat/not-a-room/read")).status, 404);
  assert.deepEqual((await call("/api/chat/" + room + "/read")).body, { ends: null, msgs: [] }, "nothing yet");
  assert.equal((await call("/api/chat/" + room + "/post", { body: sealed, ends })).status, 400, "who you are in this chat");
  assert.equal((await call("/api/chat/" + room + "/post", { body: "not base64!", me: "sam-device-1", ends })).status, 400, "only scrambled text");
  assert.equal((await call("/api/chat/" + room + "/post", { body: "x".repeat(C.LIMITS.body + 1), me: "sam-device-1", ends })).status, 400, "not too long");

  let r = await call("/api/chat/" + room + "/post", { body: sealed, me: "sam-device-1", ends, endpoint: phoneA });
  assert.equal(r.status, 200);
  assert.equal(r.body.ends, ends + day, "vanishes a day after the reminder ends");
  assert.equal(store.t.pings.length, 0, "nobody else to tell yet");
  assert.equal((await call("/api/chat/" + room + "/watch", { me: "lee-device-1", on: true, endpoint: phoneB })).body.watching, true, "a reader can ask for alerts before saying anything");
  r = await call("/api/chat/" + room + "/post", { body: sealed, me: "sam-device-1", ends, endpoint: phoneA });
  assert.deepEqual(store.t.pings.map(p => p.endpoint), [phoneB], "the others are woken, never the sender");
  await call("/api/chat/" + room + "/post", { body: sealed, me: "lee-device-1", ends, endpoint: phoneB });
  assert.deepEqual(store.t.pings.map(p => p.endpoint), [phoneB, phoneA]);
  assert.deepEqual((await call("/api/chat/inbox", { endpoint: phoneB })).body.rooms, [{ room, n: 1 }], "the inbox says which room, never what");
  assert.deepEqual((await call("/api/chat/inbox", { endpoint: phoneB })).body.rooms, [], "once");
  r = await call("/api/chat/" + room + "/read", { since: 0 });
  assert.equal(r.body.msgs.length, 3);
  assert.deepEqual(Object.keys(r.body.msgs[0]).sort(), ["at", "body", "id", "me"], "scrambled text and a random device id, nothing else");
  assert.equal((await call("/api/chat/" + room + "/read", { since: r.body.msgs[2].at })).body.msgs.length, 0);
  // Leaving stops the alerts.
  await call("/api/chat/" + room + "/watch", { me: "lee-device-1", on: false });
  await call("/api/chat/" + room + "/post", { body: sealed, me: "sam-device-1", ends, endpoint: phoneA });
  assert.equal(store.t.pings.length, 2);

  // Limits: 20 people, 500 messages.
  for (let i = 0; i < C.LIMITS.people - 2; i++) await call("/api/chat/" + room + "/post", { body: sealed, me: "person-" + String(i).padStart(4, "0"), ends });
  r = await call("/api/chat/" + room + "/post", { body: sealed, me: "one-too-many", ends });
  assert.deepEqual([r.status, r.body.error], [403, "This chat is full. It holds 20 people."]);
  assert.equal((await call("/api/chat/" + room + "/post", { body: sealed, me: "sam-device-1", ends })).status, 200, "people already in can still talk");
  const full = memoryChat(), id2 = (await W.derive("k:EEEEEEEEEEEEEEEEEEEEEE")).room;
  for (let i = 0; i < C.LIMITS.messages; i++) full.t.msgs.push({ id: "m" + i, room: id2, me: "x", at: 1, body: "x" });
  full.t.rooms.set(id2, { id: id2, ends, created: now });
  const req = new Request(base + "/api/chat/" + id2 + "/post", { method: "POST", headers: { origin: base }, body: JSON.stringify({ body: sealed, me: "sam-device-1", ends }) });
  assert.equal((await (await C.handleChat(req, {}, new URL(req.url), { store: full, now })).json()).error, "This chat is full. It holds 500 messages.");
  // A room can't be made to outlive the limit.
  const far = (await W.derive("k:FFFFFFFFFFFFFFFFFFFFFF")).room;
  assert.equal((await call("/api/chat/" + far + "/post", { body: sealed, me: "sam-device-1", ends: now + 9e12 })).body.ends, now + C.LIMITS.life + day);

  // Vanishing: on time, with everything in it, and it can't be brought back.
  assert.equal(await C.cleanChats({}, ends + day - 60e3, { store }), 0, "not before");
  now = ends + day + 60e3;
  assert.equal((await call("/api/chat/" + room + "/read")).status, 410, "ended the moment it's due, even before the clean-up runs");
  assert.ok(await C.cleanChats({}, now, { store }) >= 1);
  assert.equal(store.t.msgs.filter(m => m.room === room).length, 0, "the messages are gone");
  assert.equal(store.t.people.filter(p => p.room === room).length, 0, "and who was watching");
  assert.equal((await call("/api/chat/" + room + "/post", { body: sealed, me: "sam-device-1", ends: now + day })).status, 410, "not brought back");

  // End for everyone: at once.
  now = Date.parse("2026-11-16T17:00:00Z");
  const quick = (await W.derive("k:GGGGGGGGGGGGGGGGGGGGGG")).room;
  await call("/api/chat/" + quick + "/post", { body: sealed, me: "sam-device-1", ends });
  assert.deepEqual((await call("/api/chat/" + quick + "/end")).body, { ended: true });
  assert.equal(store.t.msgs.filter(m => m.room === quick).length, 0);
  assert.deepEqual(await call("/api/chat/" + quick + "/read"), { status: 410, body: { ended: true, msgs: [] } });

  // On the page: a lazy file, opened from the reminder; alerts carry no words.
  const app = readFileSync(join(root, "public/app.js"), "utf8"), sw = readFileSync(join(root, "public/sw.js"), "utf8");
  assert.ok(app.includes('id="chatb">Chat about this</button>') && app.includes('import("/chat.js")'), "Chat about this, loaded only when tapped");
  assert.ok(app.includes("(c.r.r?'':'<button type=\"button\" class=\"btn s-call\" id=\"chatb\">Chat about this</button>')"), "a saved reminder (every reminder in Today) has Chat as a button under its stack");
  assert.ok(!firstVisit({ cache: true }).includes("chat.js") && !firstVisit({ cache: true }).includes("chat.css"), "not part of the first visit");
  assert.ok(sw.includes('fetch("/api/chat/inbox"') && sw.includes('"New message in the chat"'), "the service worker says only that there's a message");
  assert.match(readFileSync(join(root, "public/privacy/index.html"), "utf8"), /id="chat"/);
});

test("a slash date that could go either way follows the device's order: 12/5 is December 5 in the US, 12 May elsewhere", () => {
  const now = new Date("2026-11-16T17:00:00Z"), timeZone = "America/New_York";
  const when = p => p.start.toLocaleString("en-US", { timeZone, month: "short", day: "numeric", hour: "numeric" });
  assert.equal(when(R.parse("Book club 12/5 7pm", { now, timeZone, monthFirst: true })), "Dec 5, 7 PM");
  assert.equal(when(R.parse("Book club 12/5 7pm", { now, timeZone, monthFirst: false })), "May 12, 7 PM");
  // A date that can only be read one way is read that way, whatever the order.
  assert.equal(when(R.parse("Party 11/28 7pm", { now, timeZone, monthFirst: false })), "Nov 28, 7 PM");
  assert.equal(when(R.parse("Party 28/11 7pm", { now, timeZone, monthFirst: true })), "Nov 28, 7 PM");
  assert.equal(R.localeMonthFirst("en-US"), true);
  assert.equal(R.localeMonthFirst("en-CA") || R.localeMonthFirst("en-US"), true);
  assert.equal(R.localeMonthFirst("en-GB"), false);
  assert.equal(R.localeMonthFirst("en-IN"), false);
});

test("a reminder from a photo on the website: a camera button only where the browser can read images on the device", () => {
  const html = readFileSync(join(root, "public/index.html"), "utf8"), app = readFileSync(join(root, "public/app.js"), "utf8"), sp = readFileSync(join(root, "public/smartpaste.js"), "utf8");
  assert.match(html, /<button type="button" class="cap-talk" id="photo" aria-label="Reminder from a photo"[^>]* hidden>/, "hidden until the page knows it can work");
  assert.match(html, /<input type="file" id="photo-in" accept="image\/\*" hidden>/);
  assert.ok(app.includes('if("LanguageModel" in self&&!window.__rmNative)LanguageModel.availability({expectedInputs:[{type:"text",languages:["en"]},{type:"image"}]') && app.includes('if(a!=="unavailable")PH.btn.hidden=false;'),
    "shown only where the browser can read images on the device, and never in the iPhone app, which has its own camera");
  assert.ok(app.includes("m.offer({image,auto:true,"), "choosing a photo starts reading at once");
  assert.ok(app.includes("if(!fs.length&&img&&!PH.btn.hidden)"), "a photo dropped on the page is read the same way, and only where it can be");
  assert.ok(sp.includes('if (auto) el.querySelector(".sp-go").click();'));
  assert.ok(!/fetch\(|XMLHttpRequest|sendBeacon/.test(sp), "the photo is never sent anywhere");
});

test("chat photos and voice notes: scrambled on the device, sent only by signed-in accounts, kept privately, gone with the chat", async () => {
  const C = await import("../worker/chat.js");
  const { mkdtempSync, writeFileSync } = await import("node:fs"), { tmpdir } = await import("node:os"), { pathToFileURL } = await import("node:url");
  const dir = mkdtempSync(join(tmpdir(), "rm-chat-"));
  writeFileSync(join(dir, "chat.mjs"), readFileSync(join(root, "public/chat.js"), "utf8").replace('from "/remmynd.js"', "from " + JSON.stringify(pathToFileURL(join(root, "lib/remmynd.js")).href)));
  const W = await import(pathToFileURL(join(dir, "chat.mjs")).href);
  const { room, key } = await W.derive("k:HHHHHHHHHHHHHHHHHHHHHH"), other = await W.derive("k:IIIIIIIIIIIIIIIIIIIIII");

  // On the device: bytes scrambled with the chat's key; a wrong key opens nothing.
  const photo = new Uint8Array(5000).map((_, i) => i % 251);
  const sealed = await W.sealBytes(key, photo);
  assert.equal(sealed.length, photo.length + 28, "a 12-byte IV and a 16-byte tag, nothing else");
  assert.deepEqual(await W.openBytes(key, sealed), photo);
  assert.equal(await W.openBytes(other.key, sealed), null);

  // On the server.
  const store = memoryChat(), accounts = memoryStore(), base = "https://remmynd.space", day = 864e5;
  let now = Date.parse("2026-11-16T17:00:00Z");
  const ends = now + 3600e3, sam = proAccount(accounts, "user-sam-0001", "sam@example.com", now);
  const objects = new Map(), bucket = {
    put: async (k, v) => { objects.set(k, new Uint8Array(v)); },
    get: async k => objects.has(k) ? { body: objects.get(k) } : null,
    delete: async ks => { for (const k of [].concat(ks)) objects.delete(k); }
  };
  const deps = () => ({ store, accounts, files: bucket, now });
  const json = async (path, body) => { const req = new Request(base + path, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify(body) }); const r = await C.handleChat(req, {}, new URL(req.url), deps()); return { status: r.status, body: await r.json() }; };
  const upload = async (bytes, { cookie = sam, me = "sam-device-1", origin = base, r = room } = {}) => {
    const req = new Request(base + "/api/chat/" + r + "/file?me=" + me, { method: "POST", headers: { "content-type": "application/octet-stream", origin, ...(cookie ? { cookie } : {}) }, body: bytes });
    const res = await C.handleChat(req, {}, new URL(req.url), deps()); return { status: res.status, body: await res.json() };
  };
  const fetchFile = async (id, r = room) => { const req = new Request(base + "/api/chat/" + r + "/file/" + id); return C.handleChat(req, {}, new URL(req.url), deps()); };

  assert.equal((await upload(sealed, { cookie: "" })).body.need, "signin", "signed-in accounts only");
  assert.equal((await upload(sealed, { origin: "https://evil.example" })).status, 403, "this site only");
  assert.equal((await upload(sealed)).status, 404, "into a room that exists");
  await json("/api/chat/" + room + "/post", { body: await W.seal(key, { n: "Sam", t: "hi" }), me: "sam-device-1", ends });
  assert.equal((await upload(sealed, { me: "someone-else-1" })).status, 403, "only someone already in the chat");
  assert.equal((await upload(new Uint8Array(10))).status, 400, "not empty");
  assert.equal((await upload(new Uint8Array(C.LIMITS.fileBytes + 1))).status, 413, "not too big");
  const up = await upload(sealed);
  assert.equal(up.status, 200);
  assert.match(up.body.id, /^[a-f0-9]{20}$/);
  assert.deepEqual([...objects.keys()], [room + "/" + up.body.id], "kept under the room, in the private bucket");
  assert.deepEqual(objects.get(room + "/" + up.body.id), sealed, "the server keeps the scrambled bytes as they came");
  assert.equal(store.t.uploads.size, 1);
  assert.deepEqual([...store.t.uploads.keys()][0].split("|")[0], "user-sam-0001", "the daily count names the account and the day, never the chat");

  // Back out: the same scrambled bytes, never cached, never run as a page.
  const res = await fetchFile(up.body.id);
  assert.equal(res.status, 200);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), sealed);
  assert.equal(res.headers.get("content-type"), "application/octet-stream");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.match(res.headers.get("content-security-policy"), /sandbox/);
  assert.equal((await fetchFile("0".repeat(20))).status, 404);
  assert.notEqual((await fetchFile("../../etc")).status, 200, "no paths out of the room");
  assert.equal((await fetchFile(up.body.id, other.room)).status, 404, "only from its own room");

  // Limits: per chat, and per account per day.
  for (let i = 1; i < C.LIMITS.files; i++) assert.equal((await upload(sealed)).status, 200);
  assert.equal((await upload(sealed)).body.error, "This chat is full. It holds 30 photos and voice notes.");
  const r2 = other.room;
  await json("/api/chat/" + r2 + "/post", { body: await W.seal(other.key, { n: "Sam", t: "hi" }), me: "sam-device-1", ends });
  r2up: { const x = await upload(sealed, { r: r2 }); assert.equal(x.status, 429, "30 a day per account, whichever chats"); assert.match(x.body.error, /30 photos and voice notes today/); }
  now += day;
  assert.equal((await upload(sealed, { r: r2 })).status, 200, "a new day");

  // Gone with the chat: End for everyone, and the clean-up after the end.
  now -= day;
  assert.ok([...objects.keys()].some(k => k.startsWith(room + "/")));
  await json("/api/chat/" + room + "/end", {});
  assert.ok(![...objects.keys()].some(k => k.startsWith(room + "/")), "End for everyone deletes its files");
  assert.equal((await fetchFile(up.body.id)).status, 410);
  assert.ok([...objects.keys()].some(k => k.startsWith(r2 + "/")));
  assert.equal(await C.cleanChats({}, ends + day + 60e3, { store, files: bucket }), 1);
  assert.equal(objects.size, 0, "the clean-up deletes the files too");

  // The page: photos are redrawn on the device (no location), voice is capped at a minute, and the bucket is private.
  const src = readFileSync(join(root, "public/chat.js"), "utf8"), toml = readFileSync(join(root, "wrangler.toml"), "utf8");
  assert.ok(src.includes('c.getContext("2d").drawImage(img, 0, 0, w, h)') && src.includes('c.toBlob(r, "image/jpeg", q)'), "a photo is redrawn, which drops its location and camera details");
  assert.ok(src.includes("setTimeout(() => rec && rec.stop(), 60000)"), "a voice note stops at a minute");
  assert.match(toml, /\[\[r2_buckets\]\]\s*\nbinding = "CHAT_FILES"\s*\nbucket_name = "remmynd-chat-files"/);
  assert.match(readFileSync(join(root, "public/_headers"), "utf8"), /media-src 'self' blob:/, "voice notes play from the device's own copy");
});

test("numbers: daily totals with nothing about who, and a private page only the admins can find", async () => {
  const N = await import("../worker/numbers.js");
  const base = "https://remmynd.space", day = 864e5, now = Date.parse("2026-11-16T17:00:00Z");

  // Totals: a name, a day and a number. Stored in D1 that way, and nothing else.
  const runs = [];
  const db = { prepare: sql => ({ bind: (...a) => ({ run: async () => { runs.push({ sql, a }); } }), run: async () => { runs.push({ sql, a: [] }); } }) };
  await N.tally({ DB: db }, "chat.message", 1, now);
  await N.tally({ DB: db }, "alerts.set", 3, now);
  await N.tally({ DB: db }, "Not A Name", 1, now);
  await N.tally({ DB: db }, "chat.message", 0, now);
  await N.tally({}, "chat.message", 1, now);
  assert.match(runs[0].sql, /^CREATE TABLE IF NOT EXISTS daily \(day TEXT NOT NULL, name TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY \(day, name\)\)$/, "three columns: no account, email, device, address or link");
  assert.deepEqual(runs.slice(1).map(r => r.a), [["2026-11-16", "chat.message", 1], ["2026-11-16", "alerts.set", 3]], "only real names and real amounts");
  const broken = { prepare: () => { throw new Error("D1 is down"); } };
  await N.tally({ DB: broken }, "chat.message", 1, now); // never throws

  // Each event adds to its total, from the server, as it happens.
  const seen = [];
  const env = { TALLY: (name, n) => { seen.push([name, n]); } };
  const C = await import("../worker/chat.js");
  const store = memoryChat(), room = "R".repeat(22);
  const req = new Request(base + "/api/chat/" + room + "/post", { method: "POST", headers: { origin: base }, body: JSON.stringify({ body: "abc", me: "sam-device-1", ends: now + day }) });
  await C.handleChat(req, env, new URL(req.url), { store, now });
  assert.deepEqual(seen, [["chat.started", 1], ["chat.message", 1]]);
  const src = f => readFileSync(join(root, "worker", f), "utf8");
  for (const [f, names] of Object.entries({ "account.js": ["account.signin", "email.sent"], "push.js": ["alerts.set", "alerts.sent"], "count.js": ["remind.tap"], "hosts.js": ["host.claimed", "launch.published"],
    "follows.js": ["follow.new", "follow.end", "follow.mail"], "chat.js": ["chat.started", "chat.message", "chat.file"], "pro.js": ["pro.checkout"] }))
    for (const n of names) { assert.ok(src(f).includes('tally(env, "' + n + '"'), f + " tallies " + n); assert.ok(N.NAMES[n], n + " has a label"); }
  for (const f of ["account.js", "push.js", "count.js", "hosts.js", "follows.js", "chat.js", "pro.js"]) {
    const calls = [...src(f).matchAll(/tally\(env, "[a-z.]+"([^)\n]*)\)/g)];
    assert.ok(calls.length, f);
    for (const c of calls) assert.match(c[1], /^(, (1|sent|pings\.length), now)?$/, f + " tallies a count and the time, nothing about who: " + c[0]);
  }

  // The page: only for signed-in admins. Everyone else gets the ordinary Not found, the same as any missing page.
  const accounts = memoryStore(), admin = proAccount(accounts, "user-admin-01", "Owner@Example.com", now), other = proAccount(accounts, "user-other-01", "someone@example.com", now);
  const missing = "<!doctype html><title>Not found</title><h1>That page isn't here</h1>";
  const assets = { fetch: async () => new Response(missing, { status: 404, headers: { "content-type": "text/html; charset=utf-8" } }) };
  const data = { daily: [{ day: "2026-11-16", name: "chat.message", n: 12 }, { day: "2026-11-15", name: "chat.message", n: 3 }, { day: "2026-11-05", name: "chat.message", n: 5 }, { day: "2026-11-16", name: "follow.new", n: 4 }],
    signups: [now - 3600e3, now - 2 * day, now - 9 * day], totals: { accounts: 1234, hosts: 56, upcoming: 7, follows: 890, chats: 12, synced: 300 },
    pro: [{ source: "polar", product: "monthly", trial: 0 }, { source: "apple", product: "yearly", trial: 0 }, { source: "polar", product: "monthly", trial: 1 }] };
  const open = async (cookie, envX = { ADMIN_EMAILS: "owner@example.com, cofounder@example.com", ASSETS: assets }, method = "GET") => {
    const r = new Request(base + "/admin", { method, headers: cookie ? { cookie } : {} });
    const res = await N.adminResponse(r, envX, new URL(r.url), { accounts, now, data });
    return { status: res.status, html: await res.text(), h: res.headers };
  };
  for (const [who, r] of [["signed out", await open("")], ["not an admin", await open(other)], ["no admins set", await open(admin, { ASSETS: assets })], ["a POST", await open(admin, undefined, "POST")]]) {
    assert.equal(r.status, 404, who);
    assert.equal(r.html, missing, who + ": the same page as anything missing");
  }
  const r = await open(admin);
  assert.equal(r.status, 200, "an admin, whatever the case of the email");
  assert.equal(r.h.get("cache-control"), "no-store");
  assert.match(r.h.get("x-robots-tag"), /noindex/);
  assert.match(r.h.get("content-security-policy"), /default-src 'none'.*frame-ancestors 'none'/);
  assert.equal(r.h.get("x-frame-options"), "DENY");
  assert.doesNotMatch(r.html, /<script/i, "no scripts");
  assert.match(r.html, /<b>1,234<\/b><span>accounts<\/span>/);
  assert.match(r.html, /<b>2<\/b><span>paying for Pro<\/span>/);
  assert.match(r.html, /<b>1<\/b><span>on a Pro trial<\/span>/);
  assert.match(r.html, /<b>\$14\.66<\/b><span>monthly revenue, estimated<\/span>/, "7.99 a month plus 79.99 a year over twelve; trials count as nothing");
  assert.match(r.html, /<th scope="row">Chat messages<\/th><td>15<\/td><td>5<\/td><td class="up">\+200%<\/td><td>20<\/td>/, "this week, the week before, the change, thirty days");
  assert.match(r.html, /<th scope="row">New accounts<\/th><td>2<\/td><td>1<\/td><td class="up">\+100%<\/td>/, "new accounts come from the accounts themselves");
  assert.doesNotMatch(r.html, /owner@example\.com|someone@example\.com/i, "no one's email on the page");
  assert.equal((await open(admin, undefined, "HEAD")).html, "");
  // The route is the Worker's, and nothing links to it.
  assert.ok(readFileSync(join(root, "worker/index.js"), "utf8").includes('if (url.pathname === "/admin" || url.pathname === "/admin/") return adminResponse(request, env, url);'));
  assert.ok(!PAGES.some(p => /admin/.test(p)) && !/\/admin/.test(readFileSync(join(root, "public/sitemap.xml"), "utf8")), "not listed anywhere");
});

test("Pro for hosts: free limits only once Pro is on offer, lifted by Pro, every check on the server", async () => {
  const H = await import("../worker/hosts.js"), F = await import("../worker/follows.js"), P = await import("../worker/pro.js");
  const store = memoryStore(), base = "https://remmynd.space", day = 864e5;
  let now = Date.parse("2026-11-16T17:00:00Z");
  const maya = proAccount(store, "user-maya-01", "maya@example.com", now);
  let env = {};
  const call = async (path, body) => {
    const req = new Request(base + path, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", origin: base, cookie: maya }, body: body === undefined ? undefined : JSON.stringify(body) });
    const res = await H.handleHost(req, env, new URL(req.url), { store, now });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  const tpl = readFileSync(join(root, "public/at/index.html"), "utf8");
  const view = async path => { const r = await H.hostPageResponse(new Request(base + path), { ...env, ASSETS: { fetch: async () => new Response(tpl) } }, new URL(base + path), { store, now, counts: { ready: async () => {}, get: async () => 0 } }); return r.text(); };
  await call("/api/host", { handle: "maya", name: "Maya Chen" });
  const launch = (title, start, extra = {}) => call("/api/host/launch", { title, start, tz: "America/New_York", dest: "producthunt.com/posts/x", ...extra });

  // Before Pro is on offer: nobody is limited.
  assert.deepEqual(await P.planOf(env, store, "user-maya-01", now), { pro: false, limited: false, trial: false });
  const a = (await launch("Orbit beta", now + 3 * day)).body.launches[0];
  assert.equal((await launch("Orbit 2", now + 5 * day)).status, 200, "a second live launch, while Pro isn't for sale");
  let r = await call("/api/host");
  assert.equal(r.body.plan.limited, false);
  assert.ok(r.body.stats[a.id].days, "every number, while Pro isn't for sale");
  (store.t.pingLaunch ||= new Map()).set("ping-1", a.id); // someone saved it
  assert.equal((await launch("Orbit beta", now + 4 * day, { id: a.id })).status, 200, "changed after a save, while Pro isn't for sale");

  // Pro on offer to this host, who hasn't bought it: the free plan.
  env = { PRO_TESTERS: "maya@example.com" };
  r = await call("/api/host");
  assert.deepEqual([r.body.plan.pro, r.body.plan.limited, r.body.plan.full], [false, true, false]);
  assert.deepEqual(r.body.plan.free, { live: 1, reach: 100, challenges: 1, drops: 3, dares: 3, chatFiles: 10 });
  assert.deepEqual(r.body.stats[a.id], { saved: 1 }, "the saved count only");
  r = await launch("Orbit 3", now + 6 * day);
  assert.deepEqual([r.status, r.body.need], [402, "pro"], "one live launch at a time");
  assert.match(r.body.error, /one live launch at a time/);
  r = await launch("Orbit beta", now + 7 * day, { id: a.id });
  assert.deepEqual([r.status, r.body.need], [402, "pro"], "no moving it after someone saved it");
  assert.match(r.body.error, /People have saved this launch/);
  assert.equal((await launch("Orbit beta", now + 4 * day, { id: a.id, count: true })).status, 200, "a change nobody relies on is fine");
  const b = store.t.launches.get([...store.t.launches.keys()].find(k => store.t.launches.get(k).title === "Orbit 2"));
  assert.equal((await launch("Orbit two", b.start, { id: b.id })).status, 200, "a fix before anyone saves it is fine");
  assert.equal((await call("/api/host/launch/delete", { id: b.id })).status, 200, "cancelling is always allowed");
  assert.equal((await call("/api/host/brand", { color: "teal" })).status, 402, "colour is Pro");
  // An ended launch doesn't count against the one live launch.
  now += 5 * day;
  assert.equal((await launch("Orbit 3", now + day)).status, 200, "once the first has happened, the next can go up");

  // Reach: the first 100 followers on free, by when they followed.
  for (let i = 0; i < 150; i++) await store.putFollow({ host_id: "user-maya-01", who: "e:https://fcm.googleapis.com/fcm/send/" + String(i).padStart(3, "0"), endpoint: "https://fcm.googleapis.com/fcm/send/" + String(i).padStart(3, "0"), user_id: null, email: false, created: now + i });
  await store.deleteLaunch("user-maya-01", [...store.t.launches.values()].find(l => l.title === "Orbit 3").id);
  r = await launch("Orbit 4", now + 2 * day);
  assert.equal(r.body.told, 100, "free: the first 100");
  const t = await F.tellFollowers(store, { user_id: "user-maya-01" }, { id: "x" }, "live", now, P.FREE.reach);
  assert.equal(t.pushed, 100);

  // The free page says where it came from; no colour.
  let html = await view("/@maya");
  assert.match(html, /<p class="at-made"><a href="\/launch">Made with remmynd\. Make your own launch page<\/a><\/p>/);
  assert.doesNotMatch(html, /at-c-/);

  // Pro: every limit lifted.
  store.t.pro.set("polar|sub_1", { source: "polar", ref: "sub_1", user_id: "user-maya-01", product: "monthly", until: now + 30 * day, trial: 0, renews: 1, env: "", updated: now, moved: 0, voided: 0 });
  assert.deepEqual(await P.planOf(env, store, "user-maya-01", now), { pro: true, limited: false, trial: false });
  assert.equal((await launch("Orbit 5", now + 3 * day)).status, 200, "unlimited live launches");
  const o4 = [...store.t.launches.values()].find(l => l.title === "Orbit 4");
  store.t.pingLaunch.set("ping-2", o4.id);
  r = await launch("Orbit 4", now + 9 * day, { id: o4.id });
  assert.deepEqual([r.status, r.body.followed], [200, true], "changed any time, and everyone who saved it follows");
  assert.equal((await call("/api/host/brand", { color: "neon" })).status, 400);
  r = await call("/api/host/brand", { color: "teal" });
  assert.equal(r.body.host.color, "teal");
  html = await view("/@maya");
  assert.match(html, /<div class="at-brand at-c-teal">/, "the host's colour");
  assert.doesNotMatch(html, /at-made/, "no remmynd line");
  r = await launch("Orbit 6", now + 4 * day);
  assert.equal(r.body.told, 150, "Pro: every follower, up to 5,000");
  r = await call("/api/host");
  assert.ok(Array.isArray(r.body.stats[o4.id].days), "saves and who showed up, by day");

  // Showed up: "go now" taps while it's live, one number per launch and day.
  const go = (id, origin = base) => H.handleHost(new Request(base + "/api/launch/go", { method: "POST", headers: { origin }, body: JSON.stringify({ id }) }), env, new URL(base + "/api/launch/go"), { store, now });
  assert.equal((await go(o4.id)).status, 204);
  assert.equal(store.t.launchDays, undefined, "not before it's live");
  now = o4.start === undefined ? now : store.t.launches.get(o4.id).start + 60e3;
  await go(o4.id); await go(o4.id);
  assert.equal((await go(o4.id, "https://evil.example")).status, 403);
  r = await call("/api/host");
  assert.equal(r.body.stats[o4.id].gos, 2);

  // The plan comes from the account's own Pro status; colours are classes the page's policy allows.
  const src = readFileSync(join(root, "worker/hosts.js"), "utf8"), css = readFileSync(join(root, "public/at.css"), "utf8");
  assert.ok(src.includes("const plan = await planOf(env, store, host.user_id, now);") && src.includes("plan = await planOf(env, store, user, now)"));
  for (const c of H.BRAND_COLORS) assert.ok(css.includes(".at-brand.at-c-" + c + "{") && css.includes(".sw-" + c + "{"), c);
  assert.doesNotMatch(readFileSync(join(root, "public/host.js"), "utf8"), /style="/, "no inline styles: the page's policy would block them");
});

test("Pro for makers: the free plan caps what one person starts and runs; joining, taking and saving are never limited", async () => {
  const P = await import("../worker/pro.js"), X = await import("../worker/challenges.js"), D = await import("../worker/drops.js"), C = await import("../worker/chat.js");
  const base = "https://remmynd.space", day = 864e5, on = { PRO_ON: "1" };
  let now = Date.parse("2026-11-19T02:00:00Z");
  const accounts = memoryStore();
  const ana = proAccount(accounts, "user-ana-0001", "ana@example.com", now), ben = proAccount(accounts, "user-ben-0001", "ben@example.com", now);
  // Ben has Pro (a yearly plan bought on the website).
  await accounts.putPro({ source: "polar", ref: "sub_ben", userId: "user-ben-0001", product: "yearly", until: now + 365 * day, renews: true, trial: false, updated: now });
  const post = (handler, store, extra = {}) => async (path, body, cookie, env = on) => {
    const req = new Request(base + path, { method: "POST", headers: { "content-type": "application/json", origin: base, cookie }, body: JSON.stringify(body || {}) });
    const res = await handler(req, env, new URL(req.url), { store, accounts, now, ...extra });
    return { status: res.status, body: await res.json() };
  };

  // Challenges: one you started at a time on the free plan; anyone can join any number.
  const ch = post(X.handleChallenge, memoryChallenges());
  const challenge = (n, cookie, env) => ch("/api/challenge/new", { title: "Club " + n, days: 7, deadline: "07:00", tz: "America/New_York", name: "Ana" }, cookie, env);
  const first = await challenge(1, ana);
  assert.equal(first.status, 200);
  let r = await challenge(2, ana);
  assert.deepEqual([r.status, r.body.need, r.body.limit], [403, "pro", 1], "a second one asks for Pro");
  assert.match(r.body.error, /free plan runs 1 challenge/);
  assert.equal((await challenge(2, ana, {})).status, 200, "before Pro is on offer, nobody is limited (and a self-hosted copy never is)");
  assert.equal((await ch("/api/challenge/" + first.body.code + "/join", { name: "Ben" }, ben)).status, 200, "joining is free");
  for (let i = 0; i < 3; i++) assert.equal((await challenge("b" + i, ben)).status, 200, "Pro runs several");

  // Drops: three of yours waiting at a time; saving someone's drop is free.
  const dm = memoryDrops(), dr = post(D.handleDrop, dm.store, { files: dm.files, tell: async () => 0 });
  const meta = Buffer.from(crypto.getRandomValues(new Uint8Array(60))).toString("base64url");
  const drop = cookie => dr("/api/drop/new", { opens: now + 3600e3, meta, name: "Ana" }, cookie);
  const mine = [];
  for (let i = 0; i < P.FREE.drops; i++) { const d = await drop(ana); assert.equal(d.status, 200); mine.push(d.body.id); }
  r = await drop(ana);
  assert.deepEqual([r.status, r.body.need], [403, "pro"]);
  assert.equal((await dr("/api/drop/" + mine[0] + "/save", { on: true }, ben)).status, 200, "saving one is free");
  for (let i = 0; i < P.FREE.drops + 1; i++) assert.equal((await drop(ben)).status, 200, "Pro keeps more waiting");

  // Dares: three of yours open at a time; taking someone's dare is free.
  const da = post(D.handleDare, dm.store, { files: dm.files, tell: async () => 0 });
  const dare = cookie => da("/api/dare/new", { what: "50 push-ups", by: now + 9 * 3600e3, name: "Ana" }, cookie);
  const dares = [];
  for (let i = 0; i < P.FREE.dares; i++) { const d = await dare(ana); assert.equal(d.status, 200); dares.push(d.body.code); }
  r = await dare(ana);
  assert.deepEqual([r.status, r.body.need], [403, "pro"]);
  assert.equal((await da("/api/dare/" + dares[0] + "/take", { name: "Ben" }, ben)).status, 200, "taking one is free");
  assert.equal((await dare(ben)).status, 200);

  // Chat photos and voice notes: FREE.chatFiles a day on the free plan, LIMITS.perDay with Pro.
  const { mkdtempSync, writeFileSync } = await import("node:fs"), { tmpdir } = await import("node:os"), { pathToFileURL } = await import("node:url");
  const dir = mkdtempSync(join(tmpdir(), "rm-chat-pro-"));
  writeFileSync(join(dir, "chat.mjs"), readFileSync(join(root, "public/chat.js"), "utf8").replace('from "/remmynd.js"', "from " + JSON.stringify(pathToFileURL(join(root, "lib/remmynd.js")).href)));
  const W = await import(pathToFileURL(join(dir, "chat.mjs")).href);
  const store = memoryChat(), objects = new Map(), files = { put: async (k, v) => { objects.set(k, v); }, get: async () => null, delete: async () => {} };
  const send = async (room, me, cookie, bytes) => {
    const req = new Request(base + "/api/chat/" + room + "/file?me=" + me, { method: "POST", headers: { "content-type": "application/octet-stream", origin: base, cookie }, body: bytes });
    const res = await C.handleChat(req, on, new URL(req.url), { store, accounts, files, now });
    return { status: res.status, body: await res.json() };
  };
  const say = async (room, key, me) => {
    const req = new Request(base + "/api/chat/" + room + "/post", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ body: await W.seal(key, { n: me, t: "hi" }), me, ends: now + 3600e3 }) });
    return (await C.handleChat(req, on, new URL(req.url), { store, accounts, files, now })).status;
  };
  const sealedFor = async key => W.sealBytes(key, new Uint8Array(400).map((_, i) => i % 251));
  // A fresh room per photo keeps clear of each chat's own cap: only the daily count is under test.
  const roomN = async n => { const x = await W.derive("k:" + String(n).padStart(22, "Q")); return x; };
  let last;
  for (let i = 0; i <= P.FREE.chatFiles; i++) {
    const x = await roomN(i);
    assert.equal(await say(x.room, x.key, "ana-device-1"), 200);
    last = await send(x.room, "ana-device-1", ana, await sealedFor(x.key));
    if (i < P.FREE.chatFiles) assert.equal(last.status, 200);
  }
  assert.deepEqual([last.status, last.body.need, last.body.limit], [429, "pro", P.FREE.chatFiles], "the free plan's daily photos and voice notes");
  for (let i = 0; i <= P.FREE.chatFiles; i++) {
    const x = await roomN(100 + i);
    await say(x.room, x.key, "ben-device-1");
    assert.equal((await send(x.room, "ben-device-1", ben, await sealedFor(x.key))).status, 200, "Pro sends more");
  }

  // The plan reads the same everywhere, and a store with no purchases (a feature's own tests) never breaks a feature.
  assert.deepEqual(await P.planFor(on, accounts, await accounts.userById("user-ben-0001"), now), { pro: true, limited: false, trial: false });
  assert.deepEqual(await P.planFor(on, {}, { id: "x", email: "x@example.com" }, now), { pro: false, limited: true, trial: false });
  assert.deepEqual(await P.planFor({}, {}, { id: "x", email: "x@example.com" }, now), { pro: false, limited: false, trial: false });
});

test("Pro for hosts, launch day: alerts in your words, the day before and last call, nudges, and 50% off the first month", async () => {
  const H = await import("../worker/hosts.js"), F = await import("../worker/follows.js"), P = await import("../worker/pro.js");
  const store = memoryStore(), base = "https://remmynd.space", day = 864e5, hour = 3600e3;
  let now = Date.parse("2026-11-16T17:00:00Z");
  const maya = proAccount(store, "user-maya-01", "maya@example.com", now);
  const env = { PRO_TESTERS: "maya@example.com", POLAR_ACCESS_TOKEN: "t", POLAR_PRODUCT_MONTHLY: "prod-m", POLAR_PRODUCT_YEARLY: "prod-y", POLAR_DISCOUNT_FIRST: "disc-50" };
  const call = async (path, body, e = env) => {
    const req = new Request(base + path, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", origin: base, cookie: maya }, body: body === undefined ? undefined : JSON.stringify(body) });
    const res = await H.handleHost(req, e, new URL(req.url), { store, now });
    return { status: res.status, body: await res.json() };
  };
  const inbox = async endpoint => {
    const req = new Request(base + "/api/follow/inbox", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ endpoint }) });
    return (await (await F.handleFollow(req, env, new URL(req.url), { store, now })).json()).notes;
  };
  await call("/api/host", { handle: "maya", name: "Maya Chen" });
  const start = now + 3 * day;
  let r = await call("/api/host/launch", { title: "Orbit launch", start, tz: "America/New_York", dest: "producthunt.com/posts/orbit" });
  const id = r.body.launches[0].id;
  const E1 = "https://fcm.googleapis.com/fcm/send/one", E2 = "https://fcm.googleapis.com/fcm/send/two";
  store.t.pings ||= new Map(); store.t.pingLaunch ||= new Map();
  for (const [pid, e] of [["p1", E1], ["p2", E1], ["p3", E2]]) { store.t.pings.set(pid, { endpoint: e, at: start }); store.t.pingLaunch.set(pid, id); }

  // Free: standard alerts. Words and nudges say they come with Pro.
  r = await call("/api/host/launch", { id, title: "Orbit launch", start, tz: "America/New_York", dest: "producthunt.com/posts/orbit", words: "Upvote us!" });
  assert.deepEqual([r.status, r.body.need], [402, "pro"]);
  assert.match(r.body.error, /Alerts in your words come with Pro/);
  r = await call("/api/host/launch/nudge", { id, text: "Hi" });
  assert.deepEqual([r.status, r.body.need], [402, "pro"]);
  assert.equal((await F.saverAlerts(env, start - 23.5 * hour, { store })).sent, 0, "no day-before for free hosts");

  // 50% off the first month: a free host whose launch reached 25 saves, or whose Pro lapsed. Never without the discount set.
  assert.equal(await P.firstMonthOffer(env, store, store.t.users.get("user-maya-01"), now), null, "2 saves isn't 25");
  for (let i = 0; i < 25; i++) { store.t.pings.set("q" + i, { endpoint: "https://fcm.googleapis.com/fcm/send/s" + i, at: start }); store.t.pingLaunch.set("q" + i, id); }
  assert.deepEqual(await P.firstMonthOffer(env, store, store.t.users.get("user-maya-01"), now), { percent: 50, plan: "monthly", why: "saves" });
  assert.equal(await P.firstMonthOffer({ ...env, POLAR_DISCOUNT_FIRST: undefined }, store, store.t.users.get("user-maya-01"), now), null, "no discount set, no offer");
  assert.equal(await P.firstMonthOffer({ ...env, PRO_TESTERS: "" }, store, store.t.users.get("user-maya-01"), now), null, "not before Pro is on offer");
  assert.equal((await call("/api/host")).body.plan.discount.percent, 50, "Your page says so");
  // The checkout carries it on the monthly plan only.
  const asks = [];
  const fetchFn = async (u, init) => { asks.push(JSON.parse(init.body)); return new Response(JSON.stringify({ url: "https://polar.sh/checkout/x" }), { status: 201, headers: { "content-type": "application/json" } }); };
  const checkout = async plan => { const req = new Request(base + "/api/pro/checkout", { method: "POST", headers: { "content-type": "application/json", origin: base, cookie: maya }, body: JSON.stringify({ plan }) }); return (await P.handlePro(req, env, new URL(req.url), { store, now, fetchFn })).status; };
  assert.equal(await checkout("monthly"), 200);
  assert.equal(await checkout("yearly"), 200);
  assert.deepEqual(asks.map(a => a.discount_id), ["disc-50", undefined]);
  for (let i = 0; i < 25; i++) store.t.pingLaunch.delete("q" + i);
  store.t.pro.set("polar|old", { source: "polar", ref: "old", user_id: "user-maya-01", product: "monthly", until: now - 10 * day, trial: 0, renews: 0, env: "", updated: now - 40 * day, moved: 0, voided: 0 });
  assert.equal((await P.firstMonthOffer(env, store, store.t.users.get("user-maya-01"), now)).why, "lapsed");
  store.t.pro.get("polar|old").voided = 1;
  assert.equal(await P.firstMonthOffer(env, store, store.t.users.get("user-maya-01"), now), null, "a refund isn't a lapse");

  // Pro.
  store.t.pro.set("polar|sub_1", { source: "polar", ref: "sub_1", user_id: "user-maya-01", product: "monthly", until: now + 30 * day, trial: 0, renews: 1, env: "", updated: now, moved: 0, voided: 0 });
  assert.equal(await P.firstMonthOffer(env, store, store.t.users.get("user-maya-01"), now), null, "not while Pro");
  r = await call("/api/host/launch", { id, title: "Orbit launch", start, tz: "America/New_York", dest: "producthunt.com/posts/orbit", words: "  Upvote us at 12:01.   Every vote counts. " });
  assert.equal(r.status, 200);
  assert.equal(r.body.launches[0].words, "Upvote us at 12:01. Every vote counts.");
  assert.equal(r.body.launches[0].words.length <= H.WORDS, true);

  // Nudges: two per launch, an hour apart, to every phone that saved it, never after it ends.
  assert.equal((await call("/api/host/launch/nudge", { id, text: "" })).status, 400);
  r = await call("/api/host/launch/nudge", { id, text: "We're live on Product Hunt tomorrow. Set your alarm!" });
  assert.deepEqual([r.status, r.body.reached], [200, 2], "two phones, however many alerts each holds");
  assert.deepEqual(r.body.launches[0].nudges.left, 1);
  assert.deepEqual(await inbox(E1), [{ title: "Maya Chen: Orbit launch", body: "We're live on Product Hunt tomorrow. Set your alarm!", url: base + "/@maya/orbit-launch", tag: "nudge1:" + id }]);
  r = await call("/api/host/launch/nudge", { id, text: "Again" });
  assert.deepEqual([r.status, r.body.next], [429, now + hour], "an hour apart");
  now += hour;
  assert.equal((await call("/api/host/launch/nudge", { id, text: "Second one" })).status, 200);
  now += hour;
  assert.match((await call("/api/host/launch/nudge", { id, text: "Third" })).body.error, /both nudges/);

  // The day before, once per start time, with the host's words; 15 minutes before, the last call.
  await inbox(E1); await inbox(E2);
  assert.equal((await F.saverAlerts(env, start - 25 * hour, { store })).sent, 0, "not yet");
  assert.equal((await F.saverAlerts(env, start - 23.5 * hour, { store })).sent, 1);
  assert.equal((await F.saverAlerts(env, start - 23.4 * hour, { store })).sent, 0, "once");
  now = start - 23 * hour;
  assert.deepEqual(await inbox(E2), [{ title: "Tomorrow: Orbit launch", body: "Upvote us at 12:01. Every vote counts.", url: base + "/@maya/orbit-launch", tag: "daybefore:" + id }]);
  assert.equal((await inbox(E1)).length, 1, "each phone gets its own");
  assert.equal((await F.saverAlerts(env, start - 20 * hour, { store })).sent, 0, "a day-before is sent in its first hour or not at all");
  assert.equal((await F.saverAlerts(env, start - 10 * 60e3, { store })).sent, 1);
  now = start - 9 * 60e3;
  assert.deepEqual((await inbox(E1)).map(n => [n.title, n.url]), [["Orbit launch starts in 15 minutes", "https://producthunt.com/posts/orbit"]]);
  // Moved: the new time gets its own day-before.
  const later = start + 2 * day;
  now = start - 30 * hour;
  await call("/api/host/launch", { id, title: "Orbit launch", start: later, tz: "America/New_York", dest: "producthunt.com/posts/orbit", words: "Upvote us at 12:01. Every vote counts." });
  assert.equal((await F.saverAlerts(env, later - 23.5 * hour, { store })).sent, 1, "moved: told again for the new time");
  now = later + 2 * hour;
  assert.equal((await call("/api/host/launch/nudge", { id, text: "late" })).status, 400, "not after it ends");

  // Wired into the every-minute job; the words are never sent for a free host.
  assert.ok(readFileSync(join(root, "worker/index.js"), "utf8").includes("followLive(env).then(() => saverAlerts(env))"));
});

test("Your page inside the iPhone app: Get Pro opens Apple's sheet, never the website's checkout or its offer", () => {
  const host = readFileSync(join(root, "public/host.js"), "utf8");
  assert.ok(host.includes('if (IN_APP) { try { window.webkit.messageHandlers.remmynd.postMessage({ type: "pro" }); return; } catch (e) {} }'), "the app's own purchase sheet");
  assert.ok(host.includes("(p.discount && !IN_APP ?"), "the website's discount isn't shown in the app, which keeps Apple's price");
  assert.ok(/Get Pro in the app\\?'s Settings tab\./.test(readFileSync(join(root, "public/account.js"), "utf8")), "the account sheet in the app has no checkout either");
});


/* Crews in memory, the same shape as worker/crews.js's D1 store. */
function memoryCrews() {
  const t = { crews: new Map(), members: [], kudos: [] };
  const drop = id => { t.crews.delete(id); t.members = t.members.filter(m => m.crew !== id); t.kudos = t.kudos.filter(k => k.crew !== id); };
  return { t,
    ready: async () => {},
    crew: async id => t.crews.get(id) || null,
    make: async (id, ends, now) => { if (!t.crews.has(id)) t.crews.set(id, { id, ends, created: now }); },
    members: async id => t.members.filter(m => m.crew === id).sort((a, b) => a.joined - b.joined).map(m => ({ ...m })),
    member: async (id, u) => t.members.find(m => m.crew === id && m.user_id === u) || null,
    put: async m => { const was = t.members.find(x => x.crew === m.crew && x.user_id === m.user_id); if (was) was.name = m.name; else t.members.push({ ...m, kudos: 0 }); },
    status: async (id, u, s, at) => { const m = t.members.find(x => x.crew === id && x.user_id === u); if (m) { m.status = s; m.at = at; } },
    leave: async (id, u) => { t.members = t.members.filter(m => !(m.crew === id && m.user_id === u)); },
    lastKudos: async (id, f, to) => Math.max(0, ...t.kudos.filter(k => k.crew === id && k.from_mid === f && k.to_mid === to).map(k => k.at)),
    kudos: async (id, f, to, at) => { t.kudos.push({ crew: id, from_mid: f, to_mid: to, at, seen: 0 }); const m = t.members.find(x => x.crew === id && x.mid === to); if (m) m.kudos++; },
    inbox: async u => { const mids = t.members.filter(m => m.user_id === u).map(m => m.mid); const rows = t.kudos.filter(k => !k.seen && mids.includes(k.to_mid));
      for (const k of rows) k.seen = 1; return rows.map(k => ({ crew: k.crew, from_mid: k.from_mid, at: k.at, name: (t.members.find(m => m.crew === k.crew && m.mid === k.from_mid) || {}).name })); },
    clean: async now => { const old = [...t.crews.values()].filter(c => c.ends < now - 864e5); for (const c of old) drop(c.id); return old.length; },
    deleteUser: async u => { t.members = t.members.filter(m => m.user_id !== u); },
  };
}

test("crews: first names and statuses for a shared reminder, kudos between friends, gone a day after it ends", async () => {
  const K = await import("../worker/crews.js");
  const accounts = memoryStore(), store = memoryCrews(), base = "https://remmynd.space";
  let now = Date.parse("2026-11-17T12:00:00Z");
  const sam = proAccount(accounts, "user-sam-0001", "sam@example.com", now), lee = proAccount(accounts, "user-lee-0001", "lee@example.com", now);
  const id = "AbCdEfGhIjKlMnOpQrStUv", ends = now + 3 * 3600e3;
  const call = async (path, body, { cookie = "", origin = base } = {}) => {
    const req = new Request(base + path, { method: "POST", headers: { "content-type": "application/json", origin, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body || {}) });
    const res = await K.handleCrew(req, {}, new URL(req.url), { store, accounts, now });
    return { status: res.status, body: await res.json() };
  };

  // Signed in only, this site only, a well-formed id only.
  assert.equal((await call("/api/crew/" + id + "/read", {})).status, 401);
  assert.equal((await call("/api/crew/" + id + "/read", {}, { cookie: sam, origin: "https://evil.example" })).status, 403);
  assert.equal((await call("/api/crew/short/read", {}, { cookie: sam })).status, 404);
  assert.deepEqual((await call("/api/crew/" + id + "/read", {}, { cookie: sam })).body, { ends: null, members: [] }, "no crew yet");
  assert.equal((await call("/api/crew/" + id + "/status", { status: "way" }, { cookie: sam })).status, 404);

  // Joining: a first name, cleaned; the crew is made on the first join.
  assert.equal((await call("/api/crew/" + id + "/join", { name: "  ", ends }, { cookie: sam })).status, 400);
  let r = await call("/api/crew/" + id + "/join", { name: " Sam <b>Rivera</b>\n", ends }, { cookie: sam });
  assert.equal(r.status, 200);
  assert.equal(r.body.members[0].name, "Sam bRivera/b");
  assert.equal(r.body.members[0].me, true);
  assert.equal(r.body.members[0].status, "none");
  assert.match(r.body.members[0].id, /^[a-f0-9]{12}$/);
  assert.equal(r.body.ends, ends + 864e5);
  assert.equal(K.cleanName("x".repeat(80)).length, 30);
  r = await call("/api/crew/" + id + "/join", { name: "Lee", ends: ends + 999e9 }, { cookie: lee });
  assert.equal(r.body.members.length, 2);
  assert.equal(r.body.members.filter(m => m.me).map(m => m.name).join(), "Lee", "each sees which one is them");
  assert.ok(!JSON.stringify(r.body).includes("user-sam"), "accounts are never shown");
  assert.equal(store.t.crews.get(id).ends, ends, "the first join set when it ends");

  // Statuses.
  assert.equal((await call("/api/crew/" + id + "/status", { status: "dancing" }, { cookie: sam })).status, 400);
  now += 60e3;
  r = await call("/api/crew/" + id + "/status", { status: "late5" }, { cookie: sam });
  assert.deepEqual(r.body.members.map(m => [m.name.slice(0, 3), m.status]), [["Sam", "late5"], ["Lee", "none"]]);
  assert.equal(r.body.members[0].at, now);
  r = await call("/api/crew/" + id + "/status", { status: "made" }, { cookie: lee });
  assert.equal(r.body.members[1].status, "made");

  // Kudos: to someone else in the crew, not too often; the one who got it sees it once.
  const samId = r.body.members[0].id, leeId = r.body.members[1].id;
  assert.equal((await call("/api/crew/" + id + "/kudos", { to: leeId }, { cookie: lee })).status, 400, "not to yourself");
  assert.equal((await call("/api/crew/" + id + "/kudos", { to: "abcdefabcdef" }, { cookie: sam })).status, 404);
  r = await call("/api/crew/" + id + "/kudos", { to: leeId }, { cookie: sam });
  assert.equal(r.body.members[1].kudos, 1);
  assert.equal((await call("/api/crew/" + id + "/kudos", { to: leeId }, { cookie: sam })).status, 429);
  now += 11e3;
  assert.equal((await call("/api/crew/" + id + "/kudos", { to: leeId }, { cookie: sam })).body.members[1].kudos, 2);
  assert.deepEqual((await call("/api/crew/mine", {}, { cookie: lee })).body.kudos.map(k => k.from), ["Sam bRivera/b", "Sam bRivera/b"]);
  assert.deepEqual((await call("/api/crew/mine", {}, { cookie: lee })).body.kudos, [], "once");
  assert.equal(samId.length, 12);

  // Renaming keeps your place and status; leaving takes you out; a full crew says so.
  r = await call("/api/crew/" + id + "/join", { name: "Sammy", ends }, { cookie: sam });
  assert.deepEqual(r.body.members.map(m => [m.name, m.status]), [["Sammy", "late5"], ["Lee", "made"]]);
  assert.deepEqual((await call("/api/crew/" + id + "/leave", {}, { cookie: lee })).body, { left: true });
  assert.equal((await call("/api/crew/" + id + "/status", { status: "way" }, { cookie: lee })).status, 403);
  for (let i = 0; i < K.CREW_LIMITS.members - 1; i++) store.t.members.push({ crew: id, user_id: "u" + i, mid: i.toString(16).padStart(12, "0"), name: "P" + i, status: "none", at: now, kudos: 0, joined: now + i });
  assert.equal((await call("/api/crew/" + id + "/join", { name: "Lee", ends }, { cookie: lee })).status, 403);

  // A day after it ends: gone, for everyone.
  now = ends + 864e5 + 60e3;
  assert.equal((await call("/api/crew/" + id + "/read", {}, { cookie: sam })).status, 410);
  assert.equal(await K.cleanCrews({}, now, { store }), 1);
  assert.equal(store.t.members.length, 0);

  // Wired in: the route, the cron, the schema, and deleting an account.
  const idx = readFileSync(join(root, "worker/index.js"), "utf8");
  assert.ok(idx.includes('url.pathname.startsWith("/api/crew/")') && idx.includes("cleanCrews(env)"));
  assert.ok(readFileSync(join(root, "worker/schema.sql"), "utf8").includes("CREATE TABLE IF NOT EXISTS crew_members"));
  assert.ok(readFileSync(join(root, "worker/account.js"), "utf8").includes("cs.deleteUser(user.id)"));
});

test("Apple push: a signed provider token, device tokens per account, crew check-ins and kudos told to the others", async () => {
  const A = await import("../worker/apns.js"), K = await import("../worker/crews.js");
  const { generateKeyPairSync, createPublicKey, verify } = await import("node:crypto");
  // A throwaway P-256 key, as Apple's .p8 is.
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const env = { APNS_KEY: pem, APNS_KEY_ID: "ABC123DEFG", APNS_TEAM: "TT8BA4JZW6" };
  let now = Date.parse("2026-11-18T10:00:00Z");
  const jwt = await A.providerToken(env, now);
  const [h, c, s] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url")), { alg: "ES256", kid: "ABC123DEFG" });
  assert.deepEqual(JSON.parse(Buffer.from(c, "base64url")), { iss: "TT8BA4JZW6", iat: Math.floor(now / 1000) });
  assert.ok(verify("sha256", Buffer.from(h + "." + c), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url")), "Apple can check the signature");
  assert.equal(await A.providerToken(env, now + 40 * 60e3), jwt, "reused within the hour");
  assert.notEqual(await A.providerToken(env, now + 51 * 60e3), jwt, "renewed before Apple's hour is up");
  assert.equal(A.configured({}), false);

  // Sending: the right host for each phone, the topic, and tokens Apple says are gone are forgotten.
  const devices = new Map(), store = { ready: async () => {}, put: async d => devices.set(d.token, d), drop: async t => devices.delete(t),
    of: async users => [...devices.values()].filter(d => users.includes(d.user_id)), deleteUser: async u => { for (const [t, d] of devices) if (d.user_id === u) devices.delete(t); } };
  const sent = [];
  const fetch = async (url, init) => { sent.push({ url, init }); return { status: url.includes("dead") ? 410 : 200 }; };
  const accounts = memoryStore(), base = "https://remmynd.space";
  const sam = proAccount(accounts, "user-sam-0001", "sam@example.com", now), lee = proAccount(accounts, "user-lee-0001", "lee@example.com", now);
  const reg = async (cookie, body, path = "/api/push/apple") => {
    const req = new Request(base + path, { method: "POST", headers: { "content-type": "application/json", origin: base, cookie }, body: JSON.stringify(body) });
    const res = await A.handleApple(req, env, new URL(req.url), { store, accounts, now, fetch }); return { status: res.status, body: await res.json() };
  };
  assert.equal((await reg("", { token: "a".repeat(64) })).status, 401);
  assert.equal((await reg(sam, { token: "nope" })).status, 400);
  assert.deepEqual((await reg(sam, { token: "A".repeat(64), env: "sandbox" })).body, { ok: true, sending: true });
  assert.equal(devices.get("a".repeat(64)).env, "sandbox");
  await reg(lee, { token: "b".repeat(64) });
  devices.set("dead" + "c".repeat(60), { token: "dead" + "c".repeat(60), user_id: "user-lee-0001", env: "production" });
  assert.equal(await A.tellAccounts(env, ["user-lee-0001"], { title: "T", body: "B" }, { crew: "x" }, { store, fetch }), 1);
  assert.ok(sent[0].url.startsWith("https://api.push.apple.com/3/device/"));
  assert.equal(sent[0].init.headers["apns-topic"], "space.remmynd.app");
  assert.match(sent[0].init.headers.authorization, /^bearer ey/);
  assert.equal(devices.has("dead" + "c".repeat(60)), false, "a gone token is forgotten");
  await A.tellAccounts(env, ["user-sam-0001"], { title: "T", body: "B" }, {}, { store, fetch });
  assert.ok(sent.at(-1).url.startsWith("https://api.sandbox.push.apple.com/"), "test builds go to the sandbox");
  assert.equal(await A.tellAccounts({}, ["user-sam-0001"], {}, {}, { store, fetch }), 0, "nothing without the key");
  assert.deepEqual((await reg(sam, { token: "a".repeat(64) }, "/api/push/apple/off")).body, { ok: true });
  assert.equal(devices.has("a".repeat(64)), false);

  // Crews tell the others: a check-in (only when it changes), a kudos to the one who got it. Never which reminder.
  const told = [], crews = memoryCrews(), id = "AbCdEfGhIjKlMnOpQrStUv";
  const tell = async (e, users, alert, data) => { told.push({ users, alert, data }); return users.length; };
  const call = async (path, body, cookie) => {
    const req = new Request(base + path, { method: "POST", headers: { "content-type": "application/json", origin: base, cookie }, body: JSON.stringify(body || {}) });
    const res = await K.handleCrew(req, {}, new URL(req.url), { store: crews, accounts, now, tell }); return res.json();
  };
  await call("/api/crew/" + id + "/join", { name: "Sam", ends: now + 3600e3 }, sam);
  const joined = await call("/api/crew/" + id + "/join", { name: "Lee", ends: now + 3600e3 }, lee);
  await call("/api/crew/" + id + "/status", { status: "way" }, sam);
  assert.deepEqual(told.at(-1), { users: ["user-lee-0001"], alert: { title: "Your crew", body: "Sam is on the way." }, data: { crew: id, kind: "checkin", collapse: told.at(-1).data.collapse } });
  await call("/api/crew/" + id + "/status", { status: "way" }, sam);
  assert.equal(told.length, 1, "the same status twice tells nobody again");
  await call("/api/crew/" + id + "/status", { status: "none" }, sam);
  assert.equal(told.length, 1, "clearing it tells nobody");
  await call("/api/crew/" + id + "/kudos", { to: joined.members.find(m => m.name === "Sam").id }, lee);
  assert.deepEqual(told.at(-1).users, ["user-sam-0001"]);
  assert.equal(told.at(-1).alert.title, "Kudos from Lee");
  assert.equal(K.checkInWords("Lee", "late15").body, "Lee is running 15 minutes late.");
  assert.ok(!JSON.stringify(told).includes("Orbit"), "pushes never name the reminder");
  assert.ok(readFileSync(join(root, "worker/index.js"), "utf8").includes('"/api/push/apple/test"'));
  // A test push: to your own phones, once a minute, with Apple's answer for each.
  await reg(sam, { token: "e".repeat(64), env: "sandbox" });
  let r = await reg(sam, {}, "/api/push/apple/test");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { sent: 1, phones: [{ env: "sandbox", status: 200 }] });
  assert.ok(sent.at(-1).url.startsWith("https://api.sandbox.push.apple.com/3/device/" + "e".repeat(64)), "to Sam's own phone");
  assert.equal((await reg(sam, {}, "/api/push/apple/test")).status, 429, "once a minute");
  const nobody = proAccount(accounts, "user-new-0001", "new@example.com", now);
  assert.equal((await reg(nobody, {}, "/api/push/apple/test")).status, 404, "no iPhone yet");
  const off = async (cookie) => { const req = new Request(base + "/api/push/apple/test", { method: "POST", headers: { "content-type": "application/json", origin: base, cookie }, body: "{}" });
    return (await A.handleApple(req, {}, new URL(req.url), { store, accounts, now })).status; };
  assert.equal(await off(lee), 503, "says so when push isn't switched on");
  assert.ok(readFileSync(join(root, "worker/schema.sql"), "utf8").includes("apns_devices"));
});

/* Challenges in memory, the same shape as worker/challenges.js's D1 store. */
function memoryChallenges() {
  const t = { ch: new Map(), people: [], days: [], hosted: new Map() };
  return { t,
    ready: async () => {},
    hostPost: async (code, u, now) => { t.hosted.set(code, { code, user_id: u, created: now }); },
    hostChallenges: async (u, now) => [...t.hosted.values()].filter(h => h.user_id === u).map(h => t.ch.get(h.code)).filter(c => c && c.ends > now),
    hostPosted: async code => t.hosted.has(code),
    get: async code => t.ch.get(code) || null,
    make: async c => { t.ch.set(c.code, { ...c }); },
    madeBy: async (u, now) => [...t.ch.values()].filter(c => c.user_id === u && c.ends > now).length,
    people: async code => t.people.filter(p => p.code === code).sort((a, b) => a.joined - b.joined).map(p => ({ ...p })),
    person: async (code, u) => t.people.find(p => p.code === code && p.user_id === u) || null,
    join: async p => { const was = t.people.find(x => x.code === p.code && x.user_id === p.user_id); if (was) was.name = p.name; else t.people.push({ ...p }); },
    leave: async (code, u) => { t.people = t.people.filter(p => !(p.code === code && p.user_id === u)); t.days = t.days.filter(d => !(d.code === code && d.user_id === u)); },
    days: async code => t.days.filter(d => d.code === code).map(d => ({ user_id: d.user_id, day: d.day })),
    checkin: async (code, u, day, at) => { if (!t.days.some(d => d.code === code && d.user_id === u && d.day === day)) t.days.push({ code, user_id: u, day, at }); },
    mine: async u => [...t.ch.values()].filter(c => t.people.some(p => p.code === c.code && p.user_id === u)),
    clean: async now => { const old = [...t.ch.values()].filter(c => c.ends < now - 7 * 864e5); for (const c of old) { t.ch.delete(c.code); t.people = t.people.filter(p => p.code !== c.code); t.days = t.days.filter(d => d.code !== c.code); } return old.length; },
    deleteUser: async u => { t.people = t.people.filter(p => p.user_id !== u); t.days = t.days.filter(d => d.user_id !== u); },
  };
}

test("last one standing: check in by the deadline every day, in the challenge's time zone, or you're out", async () => {
  const X = await import("../worker/challenges.js");
  // Every feature's tables share one database: no two may use the same table name (passkey sign-in owns "challenges").
  const tables = sql => sql.map(q => (q.match(/CREATE TABLE IF NOT EXISTS (\w+)/) || [])[1]).filter(Boolean);
  const owners = [(await import("../worker/account.js")).SCHEMA, (await import("../worker/count.js")).SCHEMA, (await import("../worker/chat.js")).CHAT_SCHEMA,
    (await import("../worker/crews.js")).CREW_SCHEMA, (await import("../worker/apns.js")).APNS_SCHEMA, X.CHALLENGE_SCHEMA, (await import("../worker/drops.js")).DROP_SCHEMA].flatMap(tables);
  assert.equal(new Set(owners).size, owners.length, "a table name is used twice: " + owners.filter((t, i) => owners.indexOf(t) !== i));
  const accounts = memoryStore(), store = memoryChallenges(), base = "https://remmynd.space";
  // 9 PM in New York on 18 Nov 2026 (02:00 UTC on the 19th).
  let now = Date.parse("2026-11-19T02:00:00Z");
  const sam = proAccount(accounts, "user-sam-0001", "sam@example.com", now), lee = proAccount(accounts, "user-lee-0001", "lee@example.com", now), kim = proAccount(accounts, "user-kim-0001", "kim@example.com", now);
  const call = async (path, body, cookie = sam) => {
    const req = new Request(base + path, { method: "POST", headers: { "content-type": "application/json", origin: base, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body || {}) });
    const res = await X.handleChallenge(req, {}, new URL(req.url), { store, accounts, now });
    return { status: res.status, body: await res.json() };
  };

  // The time zone maths: local date and minutes, and a deadline found across a time-zone offset.
  assert.deepEqual(X.localNow("America/New_York", now), { date: "2026-11-18", minutes: 21 * 60 });
  const c0 = { start: "2026-11-19", deadline: "07:00", tz: "America/New_York", days: 3 };
  assert.equal(new Date(X.deadlineAt(c0, 0)).toISOString(), "2026-11-19T12:00:00.000Z", "7 AM in New York is noon UTC in November");
  assert.equal(new Date(X.deadlineAt({ ...c0, tz: "Asia/Kolkata" }, 2)).toISOString(), "2026-11-21T01:30:00.000Z");
  assert.equal(X.addDays("2026-12-31", 1), "2027-01-01");

  // Making one: signed in, sensible, starting tomorrow by default; the maker is in it.
  assert.equal((await call("/api/challenge/new", { title: "7am club", days: 21, deadline: "07:00", tz: "America/New_York" }, "")).status, 401);
  assert.equal((await call("/api/challenge/new", { title: "", days: 21, deadline: "07:00" })).status, 400);
  assert.equal((await call("/api/challenge/new", { title: "x", days: 200, deadline: "07:00" })).status, 400);
  assert.equal((await call("/api/challenge/new", { title: "x", days: 7, deadline: "7am" })).status, 400);
  assert.equal((await call("/api/challenge/new", { title: "x", days: 7, deadline: "07:00", tz: "America/New_York", start: "2026-11-18" })).status, 400, "today's 7 AM has passed");
  let r = await call("/api/challenge/new", { title: " 7am <club> ", days: 3, deadline: "07:00", tz: "America/New_York", name: "Sam" });
  assert.equal(r.status, 200);
  const code = r.body.code;
  assert.match(code, /^[a-z0-9]{8}$/);
  assert.equal(r.body.title, "7am club");
  assert.equal(r.body.start, "2026-11-19");
  assert.deepEqual([r.body.started, r.body.standing, r.body.mine, r.body.today.index], [1, 1, true, -1]);

  // Joining: before it starts, with a first name; others see first names only.
  assert.equal((await call("/api/challenge/" + code + "/join", { name: "" }, lee)).status, 400);
  r = await call("/api/challenge/" + code + "/join", { name: "Lee" }, lee);
  assert.deepEqual(r.body.members.map(m => [m.name, !!m.me]), [["Sam", false], ["Lee", true]]);
  assert.ok(!JSON.stringify(r.body).includes("user-"), "accounts are never shown");
  assert.equal((await call("/api/challenge/" + code + "/checkin", {}, lee)).body.error, "It hasn't started yet. The first check-in is on 2026-11-19.");
  assert.equal((await call("/api/challenge/" + code + "/checkin", {}, kim)).status, 403, "join first");

  // Day 1, 6:30 AM New York: both check in. Kim joins in time (before the first deadline).
  now = Date.parse("2026-11-19T11:30:00Z");
  await call("/api/challenge/" + code + "/checkin", {}, sam);
  r = await call("/api/challenge/" + code + "/checkin", {}, lee);
  assert.equal(r.body.members.find(m => m.me).today, true);
  assert.equal((await call("/api/challenge/" + code + "/join", { name: "Kim" }, kim)).status, 200);
  // After the deadline: Kim missed day 1 and is out; joining has closed.
  now = Date.parse("2026-11-19T12:05:00Z");
  r = await call("/api/challenge/" + code + "/read", {}, sam);
  assert.deepEqual([r.body.started, r.body.standing], [3, 2]);
  assert.equal(r.body.members.find(m => m.name === "Kim").out, 0);
  assert.equal((await call("/api/challenge/" + code + "/checkin", {}, sam)).body.error, "Today's check-in closed at 07:00.");
  const dana = proAccount(accounts, "user-dan-0001", "dana@example.com", now);
  assert.equal((await call("/api/challenge/" + code + "/join", { name: "Dana" }, dana)).status, 403, "joining closes at the first deadline");
  assert.equal((await call("/api/challenge/" + code + "/checkin", {}, kim)).status, 400, "an out player can't check in");

  // Day 2: only Sam checks in. Lee is out after the deadline.
  now = Date.parse("2026-11-20T11:00:00Z");
  await call("/api/challenge/" + code + "/checkin", {}, sam);
  now = Date.parse("2026-11-20T12:30:00Z");
  r = await call("/api/challenge/" + code + "/read", {}, lee);
  assert.equal(r.body.standing, 1);
  assert.equal(r.body.members.find(m => m.me).out, 1);
  assert.equal(r.body.members[0].name, "Sam", "still standing first");

  // Day 3: Sam finishes.
  now = Date.parse("2026-11-21T11:59:00Z");
  await call("/api/challenge/" + code + "/checkin", {}, sam);
  now = Date.parse("2026-11-21T13:00:00Z");
  r = await call("/api/challenge/" + code + "/read", {}, sam);
  assert.deepEqual(r.body.members.find(m => m.me), { name: "Sam", kept: 3, out: null, done: true, today: true, me: true });
  assert.equal(r.body.today.over, true);
  assert.equal((await call("/api/challenge/mine", {}, sam)).body.challenges.length, 1);

  // The public page: counts, never names; joining closed now.
  const page = await (await X.challengePage(new Request(base + "/x/" + code), {}, new URL(base + "/x/" + code), { store, now })).text();
  assert.match(page, /7am club/);
  assert.match(page, /<b>3<\/b><span>started<\/span>/);
  assert.match(page, /<b>1<\/b><span>still standing<\/span>/);
  assert.ok(!page.includes("Lee") && !page.includes("Kim"), "no names on the public page");
  assert.match(page, /Joining has closed/);
  assert.equal((await X.challengePage(new Request(base + "/x/nope"), {}, new URL(base + "/x/nope"), { store, now })).status, 404);

  // A week after it ends: gone.
  now = Date.parse("2026-11-29T00:00:00Z");
  assert.equal(await X.cleanChallenges({}, now, { store }), 1);
  assert.equal(store.t.people.length, 0);
  const idx = readFileSync(join(root, "worker/index.js"), "utf8");
  assert.ok(idx.includes('url.pathname.startsWith("/x/")') && idx.includes("cleanChallenges(env)"));
});

/* Drops and dares in memory, the same shape as worker/drops.js's D1 store, plus a bucket. */
function memoryDrops() {
  const drops = new Map(), saves = new Set(), dares = new Map(), takers = [];
  const store = {
    ready: async () => {},
    drop: async id => drops.get(id) || null,
    makeDrop: async d => { drops.set(d.id, { ...d, told: 0 }); },
    setFile: async (id, size) => { drops.get(id).file = size; },
    waiting: async (u, now) => [...drops.values()].filter(d => d.user_id === u && d.opens > now).length,
    saved: async (id, u) => saves.has(id + " " + u),
    saves: async id => [...saves].filter(k => k.startsWith(id + " ")).length,
    save: async (id, u, on) => { on ? saves.add(id + " " + u) : saves.delete(id + " " + u); },
    myDrops: async u => [...drops.values()].filter(d => d.user_id === u || saves.has(d.id + " " + u)),
    toTell: async now => [...drops.values()].filter(d => !d.told && d.opens <= now),
    savers: async id => [...saves].filter(k => k.startsWith(id + " ")).map(k => k.split(" ")[1]),
    toldDrop: async id => { drops.get(id).told = 1; },
    dare: async c => dares.get(c) || null,
    makeDare: async d => { dares.set(d.code, { ...d, told: 0 }); },
    open: async (u, now) => [...dares.values()].filter(d => d.user_id === u && d.by_at > now).length,
    takers: async c => takers.filter(t => t.code === c),
    taker: async (c, u) => takers.find(t => t.code === c && t.user_id === u) || null,
    take: async t => { const had = takers.find(x => x.code === t.code && x.user_id === t.user_id); if (had) had.name = t.name; else takers.push({ ...t, proof: null }); },
    proved: async (c, u, at) => { takers.find(t => t.code === c && t.user_id === u).proof = at; },
    myDares: async u => [...dares.values()].filter(d => d.user_id === u || takers.some(t => t.code === d.code && t.user_id === u)),
    daresToTell: async now => [...dares.values()].filter(d => !d.told && d.by_at <= now),
    toldDare: async c => { dares.get(c).told = 1; },
    clean: async now => {
      const keys = [];
      for (const d of [...drops.values()]) if (d.opens < now - 30 * 864e5) { if (d.file > 0) keys.push("drops/" + d.id); drops.delete(d.id); }
      for (const d of [...dares.values()]) if (d.by_at < now - 30 * 864e5) { takers.filter(t => t.code === d.code && t.proof).forEach(t => keys.push("dares/" + d.code + "/" + t.tid)); dares.delete(d.code); }
      return keys;
    },
  };
  const objects = new Map();
  const files = { put: async (k, b) => { objects.set(k, b); }, get: async k => objects.has(k) ? { body: objects.get(k) } : null, delete: async ks => { for (const k of [].concat(ks)) objects.delete(k); } };
  return { store, files, objects, drops, dares };
}

test("drops: scrambled on the phone with the key in the link, and nothing is handed over before it opens", async () => {
  const D = await import("../worker/drops.js");
  const accounts = memoryStore(), m = memoryDrops(), base = "https://remmynd.space", told = [];
  let now = Date.parse("2026-11-19T10:00:00Z");
  const sam = proAccount(accounts, "user-sam-0001", "sam@example.com", now), lee = proAccount(accounts, "user-lee-0001", "lee@example.com", now);
  const tell = async (env, users, alert, data) => { told.push({ users, alert, data }); return users.length; };
  const deps = () => ({ store: m.store, files: m.files, accounts, now, tell });
  const call = async (path, body, cookie = sam, raw) => {
    const req = new Request(base + path, { method: "POST", headers: { "content-type": raw ? "application/octet-stream" : "application/json", origin: base, ...(cookie ? { cookie } : {}) }, body: raw || JSON.stringify(body || {}) });
    const res = await D.handleDrop(req, {}, new URL(req.url), deps());
    return { status: res.status, body: await res.json() };
  };
  const get = async path => D.handleDrop(new Request(base + path), {}, new URL(base + path), deps());

  // The phone's side: a random key, the message sealed as iv || ciphertext || tag, base64url.
  const b64u = b => Buffer.from(b).toString("base64url");
  const raw = crypto.getRandomValues(new Uint8Array(32)), key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  const seal = async bytes => { const iv = crypto.getRandomValues(new Uint8Array(12)); return new Uint8Array([...iv, ...new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes))]); };
  const meta = b64u(await seal(new TextEncoder().encode(JSON.stringify({ kind: "photo", text: "Happy birthday, Lee" }))));
  const opens = now + 2 * 3600e3;

  // Making one: signed in, a sensible time, a scrambled message only.
  assert.equal((await call("/api/drop/new", { opens, meta, file: true, name: "Sam" }, "")).status, 401);
  assert.equal((await call("/api/drop/new", { opens: now - 1, meta, name: "Sam" })).status, 400, "not in the past");
  assert.equal((await call("/api/drop/new", { opens: now + 400 * 864e5, meta, name: "Sam" })).status, 400, "not more than a year ahead");
  assert.equal((await call("/api/drop/new", { opens, meta: "Happy birthday <b>Lee</b>", name: "Sam" })).status, 400, "plain words are refused: only scrambled text");
  const made = await call("/api/drop/new", { opens, meta, file: true, name: "Sam" });
  assert.equal(made.status, 200);
  const id = made.body.id;
  assert.match(id, /^[a-z0-9]{10}$/);
  assert.equal(made.body.meta, null, "even the maker gets nothing back before it opens");

  // The photo: only from the maker, once, scrambled bytes.
  const photo = await seal(new Uint8Array(500).fill(7));
  assert.equal((await call("/api/drop/" + id + "/file", null, lee, photo)).status, 403);
  assert.equal((await call("/api/drop/" + id + "/file", null, sam, new Uint8Array(5))).status, 400, "too short to be scrambled");
  assert.equal((await call("/api/drop/" + id + "/file", null, sam, photo)).status, 200);
  assert.equal((await call("/api/drop/" + id + "/file", null, sam, photo)).status, 400, "only once");
  assert.ok(m.objects.has("drops/" + id));

  // Before it opens: anyone with the link sees who it's from and when; nothing else, and the file is refused.
  const early = await call("/api/drop/" + id + "/read", {}, "");
  assert.deepEqual([early.status, early.body.from, early.body.open, early.body.meta, early.body.opens], [200, "Sam", false, null, opens]);
  assert.equal((await get("/api/drop/" + id + "/file")).status, 425);
  const pg = await D.dropPage(new Request(base + "/d/" + id), {}, new URL(base + "/d/" + id), deps());
  const html = await pg.text();
  assert.match(html, /A drop from Sam/);
  assert.ok(!html.includes(meta), "the page doesn't carry the scrambled message before it opens");
  assert.match(pg.headers.get("content-security-policy"), /script-src 'nonce-[a-f0-9]{32}'/);
  assert.match(html, /<script nonce="[a-f0-9]{32}">var __name = function \(f\) \{ return f; \};\(/, "the bundler's __name() helper is defined, or the opener crashes in the browser");

  // Lee saves it (Lee's phone then sets its own alert for the opening), and once it's time it unscrambles with the key.
  assert.equal((await call("/api/drop/" + id + "/save", { on: true }, lee)).body.saved, true);
  assert.equal((await call("/api/drop/mine", {}, lee)).body.drops.length, 1);
  assert.equal((await call("/api/drop/mine", {}, sam)).body.drops[0].saves, 1, "the maker sees how many are waiting for it");
  now = opens + 1000;
  await D.runDrops({}, now, deps());
  assert.equal(told.length, 0, "no push for a drop: the phones alert on their own");
  const late = await call("/api/drop/" + id + "/read", {}, "");
  assert.equal(late.body.open, true);
  const sealed = Buffer.from(late.body.meta, "base64url");
  const opened = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.subarray(0, 12) }, key, sealed.subarray(12))));
  assert.equal(opened.text, "Happy birthday, Lee");
  const f = await get("/api/drop/" + id + "/file");
  assert.equal(f.status, 200);
  assert.equal(f.headers.get("content-type"), "application/octet-stream");

  // 30 days after it opened, it's gone, with its file.
  await D.runDrops({}, opens + 31 * 864e5, { ...deps(), now: opens + 31 * 864e5 });
  assert.equal(m.drops.size, 0);
  assert.ok(!m.objects.has("drops/" + id));
  assert.equal((await call("/api/drop/" + id + "/read", {}, "")).status, 404);
});

test("dares: take it, prove it with a photo before the time runs out, and the darer hears about it", async () => {
  const D = await import("../worker/drops.js");
  const accounts = memoryStore(), m = memoryDrops(), base = "https://remmynd.space", told = [];
  let now = Date.parse("2026-11-19T10:00:00Z");
  const sam = proAccount(accounts, "user-sam-0001", "sam@example.com", now), lee = proAccount(accounts, "user-lee-0001", "lee@example.com", now), kim = proAccount(accounts, "user-kim-0001", "kim@example.com", now);
  const tell = async (env, users, alert, data) => { told.push({ users, alert, data }); return users.length; };
  const deps = () => ({ store: m.store, files: m.files, accounts, now, tell });
  const call = async (path, body, cookie = sam, raw) => {
    const req = new Request(base + path, { method: "POST", headers: { "content-type": "application/json", origin: base, ...(cookie ? { cookie } : {}) }, body: raw || JSON.stringify(body || {}) });
    const res = await D.handleDare(req, {}, new URL(req.url), deps());
    return { status: res.status, body: await res.json() };
  };
  const by = now + 9 * 3600e3;

  assert.equal((await call("/api/dare/new", { what: "50 push-ups", by, name: "Sam" }, "")).status, 401);
  assert.equal((await call("/api/dare/new", { what: "", by, name: "Sam" })).status, 400);
  assert.equal((await call("/api/dare/new", { what: "x", by: now + 60e3, name: "Sam" })).status, 400, "at least 10 minutes");
  const made = await call("/api/dare/new", { what: "50 push-ups <now>", by, name: "Sam" });
  assert.equal(made.status, 200);
  const code = made.body.code;
  assert.equal(made.body.what, "50 push-ups now", "no markup kept");

  // Taking it: a first name, and Sam hears once.
  assert.equal((await call("/api/dare/" + code + "/take", { name: "" }, lee)).status, 400);
  assert.equal((await call("/api/dare/" + code + "/proof", null, lee, new Uint8Array(100))).status, 403, "take it first");
  assert.equal((await call("/api/dare/" + code + "/take", { name: "Lee" }, lee)).status, 200);
  await call("/api/dare/" + code + "/take", { name: "Lee" }, lee);
  await call("/api/dare/" + code + "/take", { name: "Kim" }, kim);
  assert.deepEqual(told.map(t => t.alert.title), ["Lee took your dare", "Kim took your dare"]);

  // Lee proves it; Sam hears, and the proof comes back as scrambled bytes only.
  const r = await call("/api/dare/" + code + "/proof", null, lee, new Uint8Array(300).fill(3));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.people.map(p => [p.name, p.state, p.me]), [["Lee", "done", true], ["Kim", "taken", false]]);
  assert.equal(told.at(-1).alert.title, "Lee did your dare");
  const tid = r.body.people[0].tid;
  const proof = await D.handleDare(new Request(base + "/api/dare/" + code + "/proof/" + tid), {}, new URL(base + "/api/dare/" + code + "/proof/" + tid), deps());
  assert.equal(proof.status, 200);
  assert.equal(proof.headers.get("content-security-policy"), "default-src 'none'; sandbox");

  // The public page: counts, no names.
  const pg = await (await D.darePage(new Request(base + "/dare/" + code), {}, new URL(base + "/dare/" + code), deps())).text();
  assert.match(pg, /Sam dares you/);
  assert.match(pg, /<b>2<\/b><span>took it<\/span>/);
  assert.ok(!pg.includes("Lee") && !pg.includes("Kim"), "no takers' names on the public page");

  // Time's up: Kim missed it, no more proofs, and Sam hears the result once.
  now = by + 1;
  assert.equal((await call("/api/dare/" + code + "/proof", null, kim, new Uint8Array(300))).status, 400);
  assert.equal((await call("/api/dare/" + code + "/take", { name: "Jo" }, sam)).status, 400);
  assert.deepEqual((await call("/api/dare/" + code + "/read", {}, kim)).body.people.map(p => p.state), ["done", "missed"]);
  await D.runDrops({}, now, deps());
  await D.runDrops({}, now + 60e3, deps());
  assert.equal(told.filter(t => t.alert.title === "Your dare closed").length, 1);
  assert.match(told.at(-1).alert.body, /^1 of 2 did it/);

  // 30 days on, the dare and the proof photo are gone.
  await D.runDrops({}, by + 31 * 864e5, { ...deps(), now: by + 31 * 864e5 });
  assert.equal(m.dares.size, 0);
  assert.equal(m.objects.size, 0);
});

test("link previews: each shared page gets a live picture, drawn here as a PNG, showing only what the page shows", async () => {
  const O = await import("../worker/ogimage.js"), G = await import("../worker/og.js");
  const { inflateSync } = await import("node:zlib");
  const base = "https://remmynd.space";

  // The PNG itself: the signature, a 1200 × 630 RGB header, chunks whose checksums add up, and pixels that unpack.
  const readPNG = bytes => {
    const b = Buffer.from(bytes);
    assert.deepEqual([...b.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const chunks = {};
    for (let at = 8; at < b.length;) {
      const len = b.readUInt32BE(at), type = b.toString("latin1", at + 4, at + 8), body = b.subarray(at + 8, at + 8 + len);
      const crc = (() => { let c = 0xFFFFFFFF; for (const x of b.subarray(at + 4, at + 8 + len)) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; } return (c ^ 0xFFFFFFFF) >>> 0; })();
      assert.equal(b.readUInt32BE(at + 8 + len), crc, type + " checksum");
      chunks[type] = body; at += 12 + len;
    }
    assert.equal(chunks.IHDR.readUInt32BE(0), 1200); assert.equal(chunks.IHDR.readUInt32BE(4), 630);
    assert.equal(chunks.IHDR[8], 8); assert.equal(chunks.IHDR[9], 2);
    const raw = inflateSync(chunks.IDAT), row = 1200 * 3, px = Buffer.alloc(row * 630);
    for (let y = 0; y < 630; y++) for (let i = 0; i < row; i++) px[y * row + i] = (raw[y * (row + 1) + 1 + i] + (y ? px[(y - 1) * row + i] : 0)) & 255;
    return (x, y) => [...px.subarray((y * 1200 + x) * 3, (y * 1200 + x) * 3 + 3)];
  };
  const at = readPNG(await O.cardPNG({ theme: "dark", eye: "Dare", title: "50 push-ups 💪 café", line: "Prove it", big: "2h left", stats: [{ n: 3, label: "took it" }] }));
  assert.deepEqual(at(5, 5), O.THEMES.dark.bg, "the corner is the background");
  let inked = 0;
  for (let x = 72; x < 900; x++) if (at(x, 280).join() !== O.THEMES.dark.bg.join()) inked++;
  assert.ok(inked > 50, "the title is drawn");
  assert.ok(readPNG(await O.cardPNG({ theme: "light", title: "x".repeat(400) })), "a long title is cut, not drawn off the edge");

  // Words for time, and the five-minute address that makes a newly sent link fetch a fresh picture.
  assert.equal(O.inText(30e3), "in 1 min");
  assert.equal(O.inText(134 * 60e3), "in 2h 14m");
  assert.equal(O.inText(180 * 60e3), "in 3h");
  assert.equal(O.inText(5 * 864e5), "in 5 days");
  assert.equal(O.leftText(134 * 60e3), "2h 14m left");
  const t0 = Date.parse("2026-11-27T10:00:00Z");
  assert.equal(O.ogImageURL(base, "/x/abc", t0), O.ogImageURL(base, "/x/abc", t0 + 60e3), "the same within five minutes");
  assert.notEqual(O.ogImageURL(base, "/x/abc", t0), O.ogImageURL(base, "/x/abc", t0 + 300e3), "new after five");
  assert.ok(!O.ogImageTags('"><script>', "<b>", s => s.replace(/[<>"]/g, "")).includes("<script"), "escaped");

  // A reminder link: its state, from the link alone.
  const start = new Date(t0 + 134 * 60e3), p = R.encode({ title: "Gym", start, durationMinutes: 60, timeZone: "Europe/London" });
  let card = await G.cardFor({}, "/r/" + p, { now: t0 });
  assert.equal(card.title, "Gym"); assert.equal(card.big, "in 2h 14m"); assert.equal(card.eye, "Reminder");
  assert.equal((await G.cardFor({}, "/r/" + p, { now: t0 + 140 * 60e3 })).big, "Live now");
  assert.equal((await G.cardFor({}, "/r/" + p, { now: t0 + 999 * 60e3 })).tone, "quiet");
  assert.equal(await G.cardFor({}, "/r/not-a-link", { now: t0 }), null);

  // The route: a PNG kept five minutes; anything unknown gets the plain picture, so a preview always has one.
  const get = path => G.ogResponse(new Request(base + path), {}, new URL(base + path), null, { now: t0, cache: null });
  let res = await get("/og/r/" + p + ".png?v=1");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.equal(res.headers.get("cache-control"), "public, max-age=300");
  readPNG(new Uint8Array(await res.arrayBuffer()));
  for (const bad of ["/og/r/zz.png", "/og/x/nope.png", "/og/nothing.png", "/og/r/" + p + ".gif", "/og/d/aaaaaaaaaa.png"]) {
    res = await get(bad);
    assert.equal(res.status, 302, bad); assert.equal(res.headers.get("location"), base + "/og.png", bad);
  }
  assert.equal((await G.ogResponse(new Request(base + "/og/r/" + p + ".png", { method: "POST" }), {}, new URL(base + "/og/r/" + p + ".png"), null, { cache: null })).status, 405);
  const worker = (await import("../worker/index.js")).default;
  assert.equal((await worker.fetch(new Request(base + "/og/nothing.png"), {}, { waitUntil() {} })).status, 302, "the Worker routes /og/");

  // A challenge, a drop and a dare: counts and times only. A drop never shows what's inside.
  const accounts = memoryStore(), ch = memoryChallenges(), dr = memoryDrops();
  let now = Date.parse("2026-11-19T02:00:00Z");
  const sam = proAccount(accounts, "user-sam-0001", "sam@example.com", now);
  const post = async (fn, path, body, deps) => {
    const req = new Request(base + path, { method: "POST", headers: { "content-type": "application/json", origin: base, cookie: sam }, body: JSON.stringify(body) });
    return (await fn(req, {}, new URL(req.url), { accounts, now, ...deps })).json();
  };
  const X = await import("../worker/challenges.js"), D = await import("../worker/drops.js");
  const code = (await post(X.handleChallenge, "/api/challenge/new", { title: "7am club", days: 21, deadline: "07:00", tz: "America/New_York", name: "Sam" }, { store: ch })).code;
  card = await G.cardFor({}, "/x/" + code, { store: ch, now });
  assert.equal(card.title, "7am club"); assert.equal(card.theme, "dark");
  assert.deepEqual(card.stats.map(s => s.label), ["started", "still in", "days"]);
  assert.equal(card.stats[0].n, 1);
  assert.ok(!JSON.stringify(card).includes("Sam"), "no names");
  const page = await (await X.challengePage(new Request(base + "/x/" + code), {}, new URL(base + "/x/" + code), { store: ch, now })).text();
  assert.match(page, new RegExp('<meta property="og:image" content="' + base + "/og/x/" + code + '\\.png\\?v=[0-9a-z]+">'));

  const raw = crypto.getRandomValues(new Uint8Array(60)), meta = Buffer.from(raw).toString("base64url");
  const drop = await post(D.handleDrop, "/api/drop/new", { opens: now + 3 * 3600e3, meta, name: "Sam" }, { store: dr.store, files: dr.files, tell: async () => 0 });
  card = await G.cardFor({}, "/d/" + drop.id, { store: dr.store, now });
  assert.equal(card.title, "A drop from Sam"); assert.equal(card.big, "Opens in 3h");
  assert.ok(!JSON.stringify(card).includes(meta.slice(0, 20)), "nothing of the scrambled message");
  assert.equal((await G.cardFor({}, "/d/" + drop.id, { store: dr.store, now: now + 4 * 3600e3 })).big, "It's open");
  assert.match(await (await D.dropPage(new Request(base + "/d/" + drop.id), {}, new URL(base + "/d/" + drop.id), { store: dr.store, now })).text(), /og\/d\/[a-z0-9]{10}\.png\?v=/);

  const dare = await post(D.handleDare, "/api/dare/new", { what: "50 push-ups", by: now + 134 * 60e3, name: "Sam" }, { store: dr.store, files: dr.files, tell: async () => 0 });
  card = await G.cardFor({}, "/dare/" + dare.code, { store: dr.store, now });
  assert.equal(card.eye, "Sam dares you"); assert.equal(card.title, "50 push-ups"); assert.equal(card.big, "2h 14m left");
  assert.deepEqual(card.stats, [{ n: 0, label: "took it" }, { n: 0, label: "did it" }]);
  assert.equal((await G.cardFor({}, "/dare/" + dare.code, { store: dr.store, now: now + 200 * 60e3 })).big, "Time's up");
  assert.match(await (await D.darePage(new Request(base + "/dare/" + dare.code), {}, new URL(base + "/dare/" + dare.code), { store: dr.store, now })).text(), /og\/dare\/[a-z0-9]{10}\.png\?v=/);

  // Host pages: the template's static picture is swapped for the page's own.
  const H = await import("../worker/hosts.js"), tpl = readFileSync(new URL("../public/at/index.html", import.meta.url), "utf8");
  const filled = H.fillPage(tpl, { title: "Launch by Sam", description: "d", canonical: base + "/@sam/x", html: "", image: base + "/og/@sam/x.png?v=1" });
  assert.ok(filled.includes('<meta property="og:image" content="' + base + '/og/@sam/x.png?v=1">'));
  assert.ok(filled.includes('<meta name="twitter:image" content="' + base + '/og/@sam/x.png?v=1">'));
  assert.ok(!filled.includes("/og.png"));
});

test("friends and groups: the private Worker is reached by a forward and asks this one only who, Pro and push", async () => {
  const I = await import("../worker/internal.js");
  const worker = (await import("../worker/index.js")).default;
  const accounts = memoryStore(), base = "https://remmynd.space", now = Date.parse("2026-11-27T10:00:00Z");
  const sam = proAccount(accounts, "user-sam-0001", "sam@example.com", now);

  // Who: a session cookie gives the account id, nothing else; anything else gives null.
  assert.equal(await I.whoIs({}, sam, { store: accounts, now }), "user-sam-0001");
  assert.equal(await I.whoIs({}, "rm_s=" + "z".repeat(40), { store: accounts, now }), null);
  assert.equal(await I.whoIs({}, "", { store: accounts, now }), null);
  assert.equal(await I.whoIs({}, null, { store: accounts, now }), null);

  // Pro: an account without a purchase has none, and an id that isn't one is refused before the database.
  assert.deepEqual(await I.plan({}, "user-sam-0001", { store: accounts, now }), { pro: false, offer: false });
  assert.deepEqual(await I.plan({}, "x'; DROP", { store: accounts, now }), { pro: false, offer: false });
  assert.deepEqual(await I.plan({ PRO_ON: "1" }, "user-sam-0001", { store: accounts, now }), { pro: false, offer: true });

  // Push: ids checked, at most 100, the words trimmed, extra fields only short names with plain values.
  const sent = [];
  const deps = { tell: async (env, users, alert, data) => { sent.push({ users, alert, data }); return users.length; } };
  assert.equal(await I.tell({}, ["user-lee-0001", "bad id!", 5], { title: "Gym at 7", body: "x".repeat(400) }, { group: "g1", Bad: "x", obj: { a: 1 } }, deps), 1);
  assert.deepEqual(sent[0].users, ["user-lee-0001"]);
  assert.equal(sent[0].alert.body.length, 300);
  assert.deepEqual(sent[0].data, { group: "g1" });
  assert.equal(await I.tell({}, [], { title: "x" }, {}, deps), 0);
  assert.equal(await I.tell({}, ["user-lee-0001"], null, {}, deps), 0);

  // The class hands its env to the same functions.
  assert.equal(typeof new I.Internal({}, {}).whoIs, "function");

  // The forward: /api/people/* and /f/* go to the PEOPLE Worker when it's bound, and nothing else does.
  const seen = [];
  const PEOPLE = { fetch: async req => { seen.push(new URL(req.url).pathname + " " + req.method); return new Response("people", { status: 200 }); } };
  const env = { PEOPLE, ASSETS: { fetch: async () => new Response("asset") } };
  assert.equal(await (await worker.fetch(new Request(base + "/api/people/me"), env, { waitUntil() {} })).text(), "people");
  assert.equal(await (await worker.fetch(new Request(base + "/f/abcdefgh"), env, { waitUntil() {} })).text(), "people");
  assert.equal(await (await worker.fetch(new Request(base + "/fun"), env, { waitUntil() {} })).text(), "asset");
  assert.deepEqual(seen, ["/api/people/me GET", "/f/abcdefgh GET"]);
  const off = await worker.fetch(new Request(base + "/api/people/me"), { ASSETS: env.ASSETS }, { waitUntil() {} });
  assert.notEqual(await off.text(), "people", "without the binding nothing is forwarded");

  // Deleting an account tells the PEOPLE Worker first, with the same session.
  seen.length = 0;
  await worker.fetch(new Request(base + "/api/account/delete", { method: "POST", headers: { cookie: sam, origin: base } }), env, { waitUntil() {} }).catch(() => {});
  assert.equal(seen[0], "/api/people/me/delete POST");

  // The privacy page says what's kept.
  const privacy = readFileSync(new URL("../public/privacy/index.html", import.meta.url), "utf8");
  assert.ok(privacy.includes('id="people"'));
});

test("chat reports: anyone in the room can report someone in it, with the words their phone opened; kept for review", async () => {
  const C = await import("../worker/chat.js");
  const store = memoryChat(), base = "https://remmynd.space", room = "A".repeat(22);
  const call = async body => { const req = new Request(base + "/api/chat/" + room + "/report", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify(body) }); const r = await C.handleChat(req, {}, new URL(req.url), { store, now: 1_800_000_000_000 }); return { status: r.status, body: await r.json() }; };
  await store.makeRoom(room, 1_900_000_000_000, 1); await store.join(room, "meAAAAAAAAAAAAAA"); await store.join(room, "themBBBBBBBBBBBB");
  assert.equal((await call({ me: "nobodyCCCCCCCCCC", about: "themBBBBBBBBBBBB" })).status, 404, "only someone in the room");
  const r = await call({ me: "meAAAAAAAAAAAAAA", about: "themBBBBBBBBBBBB", words: "abusive words\u0000here", reason: "Harassment" });
  assert.deepEqual(r.body, { reported: true });
  assert.equal(store.t.reports.length, 1);
  assert.equal(store.t.reports[0].words, "abusive words here");
  assert.equal(store.t.reports[0].reason, "Harassment");
  assert.ok(C.CHAT_SCHEMA.some(s => s.includes("chat_reports")));
});

test("crew reel: members add scrambled proof clips, only members list or fetch them, own clips come down, gone after 7 days", async () => {
  const K = await import("../worker/crews.js"), R = await import("../worker/crewreel.js");
  const accounts = memoryStore(), store = memoryCrews(), base = "https://remmynd.space";
  let now = Date.parse("2026-11-29T12:00:00Z");
  const sam = proAccount(accounts, "user-sam-0001", "sam@example.com", now), lee = proAccount(accounts, "user-lee-0001", "lee@example.com", now), kim = proAccount(accounts, "user-kim-0001", "kim@example.com", now);
  const t = { clips: [] }, files = new Map();
  const reel = { ready: async () => {}, list: async c => t.clips.filter(x => x.crew === c).sort((a, b) => a.at - b.at), clip: async (c, id) => t.clips.find(x => x.crew === c && x.id === id) || null,
    add: async c => { t.clips.push({ ...c }); }, remove: async id => { t.clips = t.clips.filter(x => x.id !== id); },
    countSince: async (u, s) => t.clips.filter(x => x.user_id === u && x.at > s).length,
    old: async before => t.clips.filter(x => x.at < before || !store.t.crews.has(x.crew)), ofUser: async u => t.clips.filter(x => x.user_id === u) };
  const bucket = { put: async (k, v) => { files.set(k, v); }, get: async k => (files.has(k) ? { body: files.get(k) } : null), delete: async k => { files.delete(k); } };
  const id = "AbCdEfGhIjKlMnOpQrStUv";
  const deps = () => ({ store, accounts, now, reel, files: bucket });
  const call = async (path, body, cookie, { raw, method = "POST" } = {}) => {
    const req = new Request(base + path, { method, headers: { "content-type": raw ? "application/octet-stream" : "application/json", origin: base, cookie }, body: method === "GET" ? undefined : raw || JSON.stringify(body || {}) });
    const res = await K.handleCrew(req, {}, new URL(req.url), deps());
    return { status: res.status, res };
  };
  await call("/api/crew/" + id + "/join", { name: "Sam", ends: now + 3600e3 }, sam);
  await call("/api/crew/" + id + "/join", { name: "Lee", ends: now + 3600e3 }, lee);
  const clip = new Uint8Array(4000).map((_, i) => i % 251);

  assert.equal((await call("/api/crew/" + id + "/reel/add", null, kim, { raw: clip })).status, 403, "not in the crew");
  assert.equal((await call("/api/crew/" + id + "/reel/add", null, sam, { raw: new Uint8Array(10) })).status, 400, "too small to be a scrambled clip");
  let r = await call("/api/crew/" + id + "/reel/add", null, sam, { raw: clip });
  assert.equal(r.status, 200);
  const cid = (await r.res.json()).clip.id;
  assert.equal(files.size, 1);

  r = await call("/api/crew/" + id + "/reel", {}, lee);
  assert.deepEqual((await r.res.json()).clips, [{ id: cid, by: store.t.members.find(m => m.user_id === "user-sam-0001").mid, name: "Sam", at: now }]);
  assert.equal((await call("/api/crew/" + id + "/reel", {}, kim)).status, 403);
  r = await call("/api/crew/" + id + "/reel/" + cid, null, lee, { method: "GET" });
  assert.equal(r.status, 200);
  assert.equal(r.res.headers.get("cache-control"), "no-store");
  assert.deepEqual(new Uint8Array(await r.res.arrayBuffer()), clip);
  assert.equal((await call("/api/crew/" + id + "/reel/" + cid, null, kim, { method: "GET" })).status, 403);

  assert.equal((await call("/api/crew/" + id + "/reel/" + cid + "/delete", {}, lee)).status, 403, "only your own");
  for (let i = 0; i < R.REEL.perDay - 1; i++) await call("/api/crew/" + id + "/reel/add", null, sam, { raw: clip });
  assert.equal((await call("/api/crew/" + id + "/reel/add", null, sam, { raw: clip })).status, 429, "a few a day");
  assert.deepEqual(await (await call("/api/crew/" + id + "/reel/" + cid + "/delete", {}, sam)).res.json(), { deleted: true });

  now += 8 * 864e5;
  assert.equal(await R.cleanReel({}, now, { reel, files: bucket }), R.REEL.perDay - 1);
  assert.equal(files.size, 0);
  assert.ok(R.REEL_SCHEMA.some(s => s.includes("crew_reel")));
});

test("hosts' challenges: a Pro host posts a challenge for followers, followers in the app hear, it shows on the host page", async () => {
  const X = await import("../worker/challenges.js"), H = await import("../worker/hosts.js");
  const accounts = memoryStore(), store = memoryChallenges(), base = "https://remmynd.space";
  const now = Date.parse("2026-11-29T10:00:00Z");
  const maya = proAccount(accounts, "user-maya-0001", "maya@example.com", now);
  accounts.t.hosts.set("user-maya-0001", { user_id: "user-maya-0001", handle: "maya", name: "Maya", bio: "", link: "" });
  accounts.t.follows = new Map([["a", { host_id: "user-maya-0001", who: "u:f1", user_id: "user-fan-0001" }], ["b", { host_id: "user-maya-0001", who: "e:x", endpoint: "https://push.example/x" }]]);
  const told = [];
  const call = async (body, cookie, planPro = true) => {
    const req = new Request(base + "/api/challenge/new", { method: "POST", headers: { "content-type": "application/json", origin: base, cookie }, body: JSON.stringify(body) });
    const res = await X.handleChallenge(req, {}, new URL(req.url), { store, accounts, now, planOf: async () => ({ pro: planPro }), tell: async (env, users, alert, data) => { told.push({ users, alert, data }); return users.length; } });
    return { status: res.status, body: await res.json() };
  };
  const base7 = { title: "7am club", days: 7, deadline: "07:00", tz: "UTC", name: "Maya" };
  assert.equal((await call({ ...base7, host: true }, maya, false)).status, 402, "Pro only");
  const r = await call({ ...base7, host: true }, maya);
  assert.equal(r.status, 200);
  assert.equal(r.body.hosted, true);
  assert.equal(r.body.told, 1, "only followers with an account (the app) are pushed");
  assert.deepEqual(told[0].users, ["user-fan-0001"]);
  assert.match(told[0].alert.body, /New challenge: 7am club, 7 days/);
  assert.equal(told[0].data.kind, "challenge");
  // A plain challenge isn't posted anywhere.
  const plain = await call(base7, maya);
  assert.equal(plain.body.hosted, undefined);
  assert.equal(store.t.hosted.size, 1);
  // The host page lists it.
  const page = await H.hostPageResponse(new Request(base + "/@maya"), { ASSETS: { fetch: async () => new Response('<html><head><title>x</title><meta name="description" content=""><meta property="og:title" content=""><meta property="og:description" content=""><meta property="og:url" content=""><link rel="canonical" href=""></head><body><main><section class="sec at-wrap" id="at"></section></main></body></html>') } }, new URL(base + "/@maya"), { store: accounts, now, challenges: store });
  const html = await page.text();
  assert.match(html, /Challenges<\/h2>/);
  assert.match(html, new RegExp('href="/x/' + r.body.code + '"'));
  assert.ok(!html.includes(plain.body.code), "only the posted one");
  // Someone without a launch page can't post.
  const lee = proAccount(accounts, "user-lee-0002", "lee2@example.com", now);
  assert.equal((await call({ ...base7, host: true }, lee)).status, 409);
});

test("push-started live countdown: phones register a start token, the server starts the countdown by push, dead tokens go", async () => {
  const A = await import("../worker/apns.js"), I = await import("../worker/internal.js");
  const { generateKeyPairSync } = await import("node:crypto");
  const pem = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" });
  const env = { APNS_KEY: pem, APNS_KEY_ID: "ABC123DEFG", APNS_TEAM: "TT8BA4JZW6" };
  const now = Date.parse("2026-11-30T10:00:00Z");
  const starts = new Map(), store = { ready: async () => {}, put: async () => {}, drop: async () => {}, of: async () => [],
    putStart: async d => starts.set(d.token, d), dropStart: async t => starts.delete(t), startOf: async users => [...starts.values()].filter(d => users.includes(d.user_id)) };
  const sent = [];
  const fetch = async (url, init) => { sent.push({ url, init }); return { status: url.includes("dead") ? 410 : 200 }; };
  const accounts = memoryStore(), base = "https://remmynd.space";
  const sam = proAccount(accounts, "user-sam-0001", "sam@example.com", now);
  const reg = async (cookie, body) => {
    const req = new Request(base + "/api/push/apple/start", { method: "POST", headers: { "content-type": "application/json", origin: base, cookie }, body: JSON.stringify(body) });
    const res = await A.handleApple(req, env, new URL(req.url), { store, accounts, now }); return { status: res.status, body: await res.json() };
  };
  assert.equal((await reg("", { token: "a".repeat(64) })).status, 401);
  assert.deepEqual((await reg(sam, { token: "A".repeat(64), env: "sandbox" })).body, { ok: true, sending: true });
  await reg(sam, { token: "dead" + "b".repeat(60) });
  assert.equal(starts.get("a".repeat(64)).env, "sandbox");

  const start = now + 55 * 60e3, end = start + 30 * 60e3;
  const n = await I.countdown(env, ["user-sam-0001", "not ok!"], { id: "remindab234", title: "Call Mum", start, end }, { title: "Family", body: "Call Mum in 55 min" },
    { start: (e, u, c, a) => A.startCountdown(e, u, c, a, { store, fetch, now }) });
  assert.equal(n, 1, "one phone took it; the dead token is dropped");
  assert.equal(starts.size, 1);
  const first = sent.find(x => x.url.includes("a".repeat(64)));
  assert.ok(first.url.startsWith("https://api.sandbox.push.apple.com/3/device/"));
  assert.equal(first.init.headers["apns-push-type"], "liveactivity");
  assert.equal(first.init.headers["apns-topic"], "space.remmynd.app.push-type.liveactivity");
  const aps = JSON.parse(first.init.body).aps;
  assert.equal(aps.event, "start");
  assert.equal(aps["attributes-type"], "LiveCountdownAttributes");
  assert.deepEqual(aps.attributes, { rkey: "g:remindab234", title: "Call Mum" });
  assert.equal(aps["content-state"].start, start / 1000 - 978307200, "Apple's dates count from 2001");
  assert.equal(aps.alert.body, "Call Mum in 55 min");
  assert.equal(await I.countdown(env, ["user-sam-0001"], { id: "x", title: "Bad", start: 5, end: 1 }, null, { start: async () => 99 }), 0, "nonsense times are refused");
});
