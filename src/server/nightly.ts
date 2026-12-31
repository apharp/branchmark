import type { Accounts } from "./auth/accounts.ts";
import { backUp, type LastBackup } from "./backup.ts";
import { VaultError } from "./errors.ts";

export interface NightlySettings { on: boolean; /** Such as 03:00, by the clock in `zone`. */ at: string; /** Such as Europe/London. */ zone: string; keep: number }
export interface NightlyStatus extends NightlySettings { /** False when the server has no folder for backups. */ possible: boolean; running: boolean; /** What went wrong, in full sentences. */ problem: string | null }

/** The last try. `day` is the night it was for. `ended` is null while it runs, and stays so if the server stops then. */
interface Attempt { day: string; started: number; ended: number | null; error: string | null }

const DEFAULTS: NightlySettings = { on: false, at: "03:00", zone: "UTC", keep: 7 };
const RETRY_MS = 60 * 60_000;
const LATE_MS = 26 * 60 * 60_000;

/** The latest night whose time has come, as a date in that time zone. */
export function dueDay({ at, zone }: Pick<NightlySettings, "at" | "zone">, now: number): string {
  const local = (time: number) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(time).map((x) => [x.type, x.value])); return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` }; };
  const { day, time } = local(now);
  return time >= at ? day : new Date(Date.parse(`${day}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/**
 * Makes a backup every night while the server runs. A night that was missed, because the server or the computer was off, is made up for as soon as possible.
 * The settings are in the account database, so that an administrator can change them in the app. The folder comes from the server's own settings.
 */
export class Nightly {
  readonly #accounts: Accounts;
  readonly #places: { vaults: string; state: string; to: string | null };
  readonly #report: (message: string, error: unknown) => void;
  readonly #now: () => number;
  #running: Promise<void> | null = null;

  constructor(accounts: Accounts, places: { vaults: string; state: string; to: string | null }, report: (message: string, error: unknown) => void, now = Date.now) {
    this.#accounts = accounts; this.#places = places; this.#report = report; this.#now = now;
  }

  #fact<T>(name: string): T | null { const value = this.#accounts.fact(name); return value === null ? null : JSON.parse(value) as T; }
  #settings(): NightlySettings { return this.#fact<NightlySettings>("nightly") ?? DEFAULTS; }

  status(): NightlyStatus {
    const settings = this.#settings();
    return { ...settings, possible: this.#places.to !== null, running: this.#running !== null, problem: settings.on ? this.#problem(settings) : null };
  }
  #problem(settings: NightlySettings): string | null {
    if (!this.#places.to) return "Nightly backups are on, but the server has no folder for them. Set BACKUP_TO.";
    if (this.#running) return null;
    const attempt = this.#fact<Attempt>("nightly-attempt");
    if (attempt?.error) return attempt.error;
    if (attempt && attempt.ended === null) return "The last nightly backup was interrupted. It will be tried again.";
    const last = this.#fact<LastBackup>("backup");
    if (last && !last.complete) return "The last backup does not hold every vault. The server's log says why.";
    if (attempt && attempt.day < dueDay(settings, this.#now() - LATE_MS)) return "No nightly backup has been made for more than a day.";
    return null;
  }

  set(settings: NightlySettings): NightlyStatus {
    if (settings.on && !this.#places.to) throw new VaultError("INVALID_INPUT", "The server has no folder for backups. Set BACKUP_TO first.");
    try { dueDay(settings, 0); } catch { throw new VaultError("INVALID_INPUT", "The server does not know that time zone."); }
    this.#accounts.setFact("nightly", JSON.stringify(settings));
    this.check();
    return this.status();
  }

  /** Starts a backup if one is due. Called every minute. */
  check(): void {
    const settings = this.#settings();
    const { to } = this.#places;
    if (!settings.on || !to || this.#running) return;
    const day = dueDay(settings, this.#now());
    const last = this.#fact<Attempt>("nightly-attempt");
    const failed = last !== null && (last.error !== null || last.ended === null);
    if (last && (failed ? this.#now() - last.started < RETRY_MS && this.#now() >= last.started : last.day >= day)) return;
    this.#running = this.#make(settings, to, day).catch((error) => { this.#report("The nightly backup could not be recorded", error); }).finally(() => { this.#running = null; });
  }

  async #make(settings: NightlySettings, to: string, day: string) {
    const attempt: Attempt = { day, started: this.#now(), ended: null, error: null };
    const save = () => this.#accounts.setFact("nightly-attempt", JSON.stringify(attempt));
    save(); // first, so that a crash here cannot repeat at every start
    try {
      const { problems } = await backUp({ vaults: this.#places.vaults, state: this.#places.state, to, keep: settings.keep, nightly: true });
      for (const problem of problems) this.#report("Nightly backup", new Error(problem));
    } catch (error) {
      this.#report("The nightly backup failed", error);
      attempt.error = "The last nightly backup failed. It is tried again every hour, and the server's log says why.";
    }
    attempt.ended = this.#now();
    save();
  }

  /** Returns a function that stops it. A backup that is being made is left unfinished, and made again after the next start. */
  watch(everyMs = 60_000): () => void {
    const guarded = () => { try { this.check(); } catch (error) { this.#report("Nightly backups could not be checked", error); } };
    guarded();
    const timer = setInterval(guarded, everyMs);
    return () => clearInterval(timer);
  }
  /** Settles when no backup is being made. */
  async idle() { await this.#running; }
}
