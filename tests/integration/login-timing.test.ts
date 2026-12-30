import type { Argon2Parameters } from "node:crypto";
import { expect, it, vi } from "vitest";

const work = vi.hoisted(() => [] as object[]);
vi.mock("node:crypto", async (original) => {
  const crypto = await original<typeof import("node:crypto")>();
  return { ...crypto, argon2: (algorithm: "argon2id", parameters: Argon2Parameters, done: (error: Error | null, hash: Buffer) => void) => {
    const { memory, passes, parallelism, tagLength } = parameters;
    work.push({ algorithm, memory, passes, parallelism, tagLength });
    crypto.argon2(algorithm, parameters, done);
  } };
});
const { makeSite } = await import("../helpers/vault.ts");

/** Compares the hashing work, not the clock, so a busy machine cannot make this fail. */
it("does the same password work for unknown, real and disabled usernames", async () => {
  const { accounts } = makeSite();
  await accounts.createUser("andy", "correct horse battery");
  const sam = await accounts.createUser("sam", "correct horse battery");
  accounts.setDisabled(sam.id, true);
  await accounts.checkPassword("nobody", "wrong password here"); // the decoy is ready after this
  const attempt = async (username: string) => {
    work.length = 0;
    expect(await accounts.checkPassword(username, "wrong password here")).toBeNull();
    return [...work];
  };
  const real = await attempt("andy");
  expect(real).toEqual([{ algorithm: "argon2id", memory: 65_536, passes: 3, parallelism: 1, tagLength: 32 }]);
  expect(await attempt("nobody")).toEqual(real);
  expect(await attempt("sam")).toEqual(real);
  accounts.close();
});
