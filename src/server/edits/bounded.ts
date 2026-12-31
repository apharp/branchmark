import { Worker } from "node:worker_threads";
import { VaultError, type ErrorCode } from "../errors.ts";
import type { Connections } from "../links/parse.ts";
import type { Edited, Operation } from "./operations.ts";
import type { outline } from "./sections.ts";

export type Task = { kind: "apply"; original: Uint8Array; operation: Operation } | { kind: "outline"; text: string } | { kind: "links"; texts: string[] };
export type Answer = { value: unknown } | { error: { code: ErrorCode | null; message: string; details: Record<string, unknown> } };

const LIMIT_MS = 10_000;
let worker: Worker | null = null;
let turn: Promise<unknown> = Promise.resolve();

/** Some text takes a Markdown parser minutes. In a thread of its own it cannot hold up the server, and is given up on. */
function run<T>(task: Task, limit: number): Promise<T> {
  const result = turn.then(() => new Promise<T>((resolve, reject) => {
    const mine = worker ??= new Worker(new URL("./worker.ts", import.meta.url));
    mine.unref();
    const onError = (error: Error) => done(() => reject(error), true);
    const onMessage = (answer: Answer) => done(() => {
      if ("value" in answer) return resolve(answer.value as T);
      const { code, message, details } = answer.error;
      reject(code ? new VaultError(code, message, details) : new Error(message));
    }, false);
    const done = (settle: () => void, broken: boolean) => {
      clearTimeout(timer);
      mine.off("message", onMessage).off("error", onError);
      if (broken) { worker = null; mine.on("error", () => {}); void mine.terminate(); }
      settle();
    };
    const timer = setTimeout(() => done(() => reject(new VaultError("LIMIT_EXCEEDED", "The structure of this note takes too long to work out. Read it by lines instead.")), true), limit);
    mine.on("message", onMessage).on("error", onError);
    mine.postMessage(task);
  }));
  turn = result.catch(() => {});
  return result;
}

/** The same as applyOperation(), but limited in time. */
export const applyBounded = (original: Uint8Array, operation: Operation, limit = LIMIT_MS) => run<Edited>({ kind: "apply", original, operation }, limit);
/** The same as outline(), but limited in time. */
export const outlineBounded = (text: string, limit = LIMIT_MS) => run<ReturnType<typeof outline>>({ kind: "outline", text }, limit);
/** The links and tags of several notes, limited in time together. */
export const linksBounded = (texts: string[], limit = LIMIT_MS) => run<Connections[]>({ kind: "links", texts }, limit);
