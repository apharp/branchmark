import { z } from "zod";
import { VaultError } from "../errors.ts";

/** Checks a request against its schema. Messages name the field, never its value. */
export function input<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  const [issue] = result.error.issues;
  throw new VaultError("INVALID_INPUT", issue!.path.length ? `${issue!.path.join(".")}: ${issue!.message}` : issue!.message);
}
