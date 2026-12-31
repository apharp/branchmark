import { parentPort } from "node:worker_threads";
import { VaultError } from "../errors.ts";
import { findConnections } from "../links/parse.ts";
import type { Answer, Task } from "./bounded.ts";
import { applyOperation } from "./operations.ts";
import { outline } from "./sections.ts";

parentPort!.on("message", (task: Task) => {
  let answer: Answer;
  try {
    answer = { value: task.kind === "apply" ? applyOperation(task.original, task.operation) : task.kind === "links" ? task.texts.map(findConnections) : outline(task.text) };
  } catch (error) {
    answer = { error: error instanceof VaultError ? { code: error.code, message: error.message, details: error.details } : { code: null, message: String(error), details: {} } };
  }
  parentPort!.postMessage(answer);
});
