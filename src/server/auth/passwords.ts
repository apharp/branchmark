import { argon2, randomBytes, timingSafeEqual, type Argon2Parameters } from "node:crypto";
import { promisify } from "node:util";
import { VaultError } from "../errors.ts";

const COST = { memory: 65_536, passes: 3, parallelism: 1 }; // memory in KiB
const MIN_LENGTH = 12;
const MAX_LENGTH = 1024;
const FORMAT = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

const derive = promisify(argon2) as (algorithm: "argon2id", parameters: Argon2Parameters) => Promise<Buffer>;
const encode = (bytes: Buffer) => bytes.toString("base64").replace(/=+$/, "");
// The same password can be typed as different Unicode sequences on different devices.
const normalize = (password: string) => password.normalize("NFC");

/** Returns a self-describing hash, so the cost can be raised later without breaking old passwords. */
export async function hashPassword(password: string): Promise<string> {
  const message = normalize(password);
  if ([...message].length < MIN_LENGTH || message.length > MAX_LENGTH)
    throw new VaultError("INVALID_INPUT", `Use a password of ${MIN_LENGTH} to ${MAX_LENGTH} characters.`);
  const nonce = randomBytes(16);
  const hash = await derive("argon2id", { message, nonce, tagLength: 32, ...COST });
  return `$argon2id$v=19$m=${COST.memory},t=${COST.passes},p=${COST.parallelism}$${encode(nonce)}$${encode(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [, memory, passes, parallelism, nonce, hash] = stored.match(FORMAT) ?? [];
  if (!nonce || !hash) throw new Error("Unreadable password hash.");
  if (password.length > MAX_LENGTH) return false;
  const expected = Buffer.from(hash, "base64");
  const actual = await derive("argon2id", {
    message: normalize(password), nonce: Buffer.from(nonce, "base64"), tagLength: expected.length,
    memory: Number(memory), passes: Number(passes), parallelism: Number(parallelism),
  });
  return timingSafeEqual(actual, expected);
}
