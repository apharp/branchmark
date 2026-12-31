import { expect, it } from "vitest";
import { dailyPath, fillTemplate, formatDate, namesEachDay } from "../../src/shared/dates.ts";

const at = new Date(2027, 0, 3, 15, 4, 9); // a Sunday

it("writes dates with Obsidian's letters", () => {
  const all = { "YYYY-MM-DD": "2027-01-03", "dddd, D MMMM YYYY": "Sunday, 3 January 2027", "ddd Do MMM YY": "Sun 3rd Jan 27", "HH:mm:ss h:mm A hh a": "15:04:09 3:04 PM 03 pm", "[Week] WW GGGG": "Week 53 2026", "YYYY/[Q]Q/DD": "2027/Q1/03", "D日": "3日", "": "" };
  for (const [pattern, text] of Object.entries(all)) expect(formatDate(at, pattern), pattern).toBe(text);
  for (const pattern of ["YYYY-ww", "Daily", "YYYYY", "DDDD"]) expect(formatDate(at, pattern), pattern).toBeNull();
  expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 30].map((d) => formatDate(new Date(2027, 0, d), "Do"))).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "30th"]);
  expect([[2025, 11, 29], [2026, 0, 1], [2027, 0, 4]].map(([y, m, d]) => formatDate(new Date(y!, m!, d), "GGGG-WW"))).toEqual(["2026-01", "2026-01", "2027-01"]);
});

it("fills in templates and leaves the rest alone", () => {
  expect(fillTemplate("# {{title}}\r\n{{ date }} {{time}} {{date:D MMM}} {{time:HH}} {{Title}} {{other}} {{date:qq}} {title}", { title: "A $& b", now: at }))
    .toBe("# A $& b\r\n2027-01-03 15:04 3 Jan 15 A $& b {{other}} {{date:qq}} {title}");
});

it("names daily notes, and refuses names that repeat or lead elsewhere", () => {
  expect(dailyPath({ daily: "Daily", dailyName: "YYYY/MM/YYYY-MM-DD" }, at)).toBe("Daily/2027/01/2027-01-03.md");
  expect(dailyPath({ daily: "", dailyName: "YYYY-MM-DD" }, at)).toBe("2027-01-03.md");
  for (const name of ["", "[..]/YYYY-MM-DD", "/YYYY-MM-DD", "[.]YYYY-MM-DD", "nope"]) expect(dailyPath({ daily: "", dailyName: name }, at), name).toBeNull();
  expect(["YYYY-MM-DD", "dddd D MMMM YYYY", "GGGG-[W]WW-E"].every(namesEachDay)).toBe(true);
  expect(["YYYY-MM", "MM-DD", "[today]", "dddd"].some(namesEachDay)).toBe(false);
});
