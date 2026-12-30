export type ErrorCode =
  | "PATH_INVALID" | "NOT_FOUND" | "ALREADY_EXISTS" | "REVISION_CONFLICT" | "PRECONDITION_FAILED"
  | "UNSUPPORTED_ENCODING" | "REPO_DIRTY" | "REPO_UNSAFE" | "COMMIT_PENDING" | "IO_ERROR"
  | "INVALID_INPUT" | "PERMISSION_DENIED";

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
