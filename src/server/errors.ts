export type ErrorCode =
  | "PATH_INVALID" | "NOT_FOUND" | "ALREADY_EXISTS" | "REVISION_CONFLICT" | "PRECONDITION_FAILED"
  | "UNSUPPORTED_ENCODING" | "REPO_DIRTY" | "REPO_UNSAFE" | "COMMIT_PENDING" | "IO_ERROR"
  | "INVALID_INPUT" | "PERMISSION_DENIED" | "AMBIGUOUS_MATCH" | "LIMIT_EXCEEDED";

/** Messages may reach clients: never put absolute paths or note content in them. */
export class VaultError extends Error {
  code: ErrorCode;
  details: Record<string, unknown>;
  constructor(code: ErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "VaultError";
    this.code = code;
    this.details = details;
  }
}

/** Details that are safe and useful to clients. Others, such as `cause`, may hold server paths. */
const SHARED_DETAILS = ["revision", "path", "paths", "candidates", "matches"];

/** What a client may be told about a failure. Anything unexpected becomes a plain IO_ERROR. */
export function publicError(error: unknown): { code: ErrorCode; message: string; details?: Record<string, unknown> } {
  if (!(error instanceof VaultError)) return { code: "IO_ERROR", message: "Something went wrong on the server." };
  const details = Object.fromEntries(Object.entries(error.details).filter(([key]) => SHARED_DETAILS.includes(key)));
  return { code: error.code, message: error.message, ...(Object.keys(details).length && { details }) };
}
