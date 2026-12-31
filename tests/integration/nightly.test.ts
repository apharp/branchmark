import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { backUp } from "../../src/server/backup.ts";
import { createApp } from "../../src/server/http/app.ts";
import { Nightly, dueDay } from "../../src/server/nightly.ts";
import { ORIGIN, PASSWORD, makeSite, signIn } from "../helpers/vault.ts";

const HOUR = 3_600_000;
const START = Date.parse("2027-01-10T12:00:00Z");

async function setup(possible = true) {
  const site = makeSite();
  const user = await site.accounts.createUser("andy", PASSWORD);
  await site.vaults.create(user.id, "Notes");
  const { id } = await site.vaults.create(user.id, "Second");
  const to = join(site.outside, "backups");
  mkdirSync(to);
  const clock = { now: START };
  const errors: unknown[] = [];
  const make = () => new Nightly(site.accounts, { vaults: site.root, state: site.state, to: possible ? to : null }, (_, error) => { errors.push(error); }, () => clock.now);
  const nightly = make();
  /** A minute's check at a later time. Backups are named by the real second, so each needs its own. */
  const later = async (hours: number, n = nightly) => { clock.now += hours * HOUR; const before = list().length; n.check(); await n.idle(); if (list().length !== before) await new Promise((r) => setTimeout(r, 1000)); };
  const list = () => readdirSync(to).sort();
  return { ...site, second: id, to, clock, errors, nightly, make, later, list };
}
const ON = { on: true, at: "03:00", zone: "UTC", keep: 2 };

it("knows which night is due in the person's time zone", () => {
  const day = (time: string, at = "03:00", zone = "UTC") => dueDay({ at, zone }, Date.parse(time));
  expect([day("2027-01-10T02:59:00Z"), day("2027-01-10T03:00:00Z"), day("2027-01-01T00:00:00Z")]).toEqual(["2027-01-09", "2027-01-10", "2026-12-31"]);
  expect([day("2027-01-10T07:59:00Z", "03:00", "America/New_York"), day("2027-01-10T08:00:00Z", "03:00", "America/New_York")]).toEqual(["2027-01-09", "2027-01-10"]);
  // The clock skips 02:30 on this night, and the backup is made at 03:00 instead.
  expect([day("2027-03-14T06:59:00Z", "02:30", "America/New_York"), day("2027-03-14T07:00:00Z", "02:30", "America/New_York")]).toEqual(["2027-03-13", "2027-03-14"]);
  expect(day("2027-01-10T00:00:00Z", "00:00")).toBe("2027-01-10");
});

it("makes one a night, makes up for a missed one, and keeps those made by hand", async () => {
  const s = await setup();
  await s.later(24);
  expect(s.list()).toEqual([]); // off until someone turns it on
  const { folder } = await backUp({ vaults: s.root, state: s.state, to: s.to });
  await new Promise((r) => setTimeout(r, 1000));
  s.nightly.set(ON);
  expect(s.nightly.status()).toMatchObject({ running: true, problem: null });
  await s.later(0);
  expect(s.list()).toHaveLength(2); // the first one at once, so that a mistake shows
  await s.later(14);
  expect(s.list()).toHaveLength(2);
  await s.later(1);
  expect(s.list()).toHaveLength(3);
  await s.later(1);
  expect(s.list()).toHaveLength(3);
  await s.later(100, s.make()); // the server was off for days
  expect(s.list()).toHaveLength(3); // two nightly ones, and the one made by hand
  expect(s.list()[0]).toBe(folder.split("/").at(-1));
  expect(JSON.parse(readFileSync(join(s.to, s.list()[2]!, "backup.json"), "utf8"))).toMatchObject({ nightly: true, complete: true });
  expect(s.nightly.status().problem).toBeNull();
  expect(s.errors).toEqual([]);
}, 30_000);

it("says when a backup failed, was interrupted or is incomplete, and tries again", async () => {
  const s = await setup();
  renameSync(s.to, `${s.to}-away`);
  s.nightly.set(ON);
  await s.nightly.idle();
  expect(s.nightly.status().problem).toContain("failed");
  expect(s.errors).toHaveLength(1);
  renameSync(`${s.to}-away`, s.to);
  await s.later(0.5);
  expect(s.list()).toEqual([]);
  await s.later(0.5);
  expect(s.list()).toHaveLength(1);
  expect(s.nightly.status().problem).toBeNull();

  // A vault that cannot be copied: good backups stay, and the bad ones do not pile up.
  rmSync(join(s.root, "second"), { recursive: true });
  for (let i = 0; i < 3; i++) await s.later(24);
  expect(s.nightly.status().problem).toContain("does not hold every vault");
  expect(s.list()).toHaveLength(3);
  expect(JSON.parse(readFileSync(join(s.to, s.list()[0]!, "backup.json"), "utf8")).complete).toBe(true);

  s.accounts.setFact("nightly-attempt", JSON.stringify({ day: "2027-01-13", started: s.clock.now, ended: null, error: null }));
  expect(s.make().status().problem).toContain("interrupted");
}, 30_000);

it("is set by administrators only", async () => {
  const s = await setup();
  await s.accounts.createUser("sam", PASSWORD);
  const app = await createApp({ origin: ORIGIN, hosts: ["notes.example.com"], trustedProxies: [] }, s.accounts, s.vaults, (_, e) => { s.errors.push(e); }, { all: 100_000, signIn: 100_000 }, { nightly: s.nightly });
  const server = { ...s, app, close: async () => {} };
  const [andy, sam] = [await signIn(server, "andy"), await signIn(server, "sam")];
  expect((await andy.call("GET", "/status/nightly")).body.nightly).toEqual({ on: false, at: "03:00", zone: "UTC", keep: 7, possible: true, running: false, problem: null });
  expect([(await sam.call("GET", "/status/nightly")).status, (await sam.call("PATCH", "/status/nightly", ON)).status]).toEqual([403, 403]);
  for (const bad of [{ at: "24:00" }, { at: "3:00" }, { keep: 0 }, { zone: "Nowhere/Else" }]) expect((await andy.call("PATCH", "/status/nightly", { ...ON, ...bad })).status, JSON.stringify(bad)).toBe(400);
  expect((await andy.call("PATCH", "/status/nightly", { ...ON, at: "23:15" })).body.nightly).toMatchObject({ on: true, at: "23:15", running: true });
  await s.nightly.idle();
  expect((await andy.call("GET", "/status")).body).toMatchObject({ backup: { complete: true }, nightly: { on: true, problem: null } });
  await app.close();

  const none = await setup(false);
  expect(() => none.nightly.set(ON)).toThrow("no folder for backups");
  expect(none.nightly.set({ ...ON, on: false }).possible).toBe(false);
});
