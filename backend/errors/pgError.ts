import { HttpError } from "./HttpError.ts";

/** PostgreSQL error fields we read. Never send `message` or `detail` to clients. */
export interface PgErrorFields {
  code: string;
  message?: string;
  constraint?: string;
}

const SQLSTATE = /^[0-9A-Z]{5}$/;

/** True for errors that carry a SQLSTATE (pg DatabaseError, or a test double). */
export function isPgError(error: unknown): error is PgErrorFields {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    SQLSTATE.test(error.code)
  );
}

export function getPgCode(error: unknown): string | undefined {
  return isPgError(error) ? error.code : undefined;
}

/**
 * Returns the message of a custom business exception (SQLSTATE P0001), such as
 * "overlap" or "insufficient". Modules map these to their own HttpError;
 * the shared mapper deliberately does not.
 */
export function getBusinessMessage(error: unknown): string | undefined {
  return isPgError(error) && error.code === "P0001" ? error.message : undefined;
}

const CONNECTION_ERRORS = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT"]);
const CONNECTION_MESSAGES = new Set([
  "timeout exceeded when trying to connect",
  "Connection terminated unexpectedly",
]);

function isConnectionProblem(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ("code" in error && typeof error.code === "string") {
    if (CONNECTION_ERRORS.has(error.code)) return true;
  }
  return error instanceof Error && CONNECTION_MESSAGES.has(error.message);
}

/**
 * Maps generic database failures to a safe HttpError.
 * Returns undefined for anything else (including P0001), which becomes a safe 500.
 */
export function mapPgError(error: unknown): HttpError | undefined {
  const code = getPgCode(error);

  switch (code) {
    case "23505":
      return new HttpError(409, "DUPLICATE_RESOURCE", "Resource already exists");
    case "23503":
      return new HttpError(
        409,
        "REFERENCE_CONFLICT",
        "Operation conflicts with a related resource",
      );
    case "23P01":
      return new HttpError(
        409,
        "RESOURCE_CONFLICT",
        "Resource conflicts with an existing record",
      );
    case "23502":
      return new HttpError(400, "MISSING_DATA", "Required data is missing");
    case "23514":
      return new HttpError(
        400,
        "CONSTRAINT_VIOLATION",
        "Data violates a required constraint",
      );
    case "22P02":
    case "22001":
    case "22003":
    case "22007":
    case "22008":
      return new HttpError(400, "INVALID_DATA_FORMAT", "Invalid data format");
    case "P0002":
      return new HttpError(404, "NOT_FOUND", "Resource not found");
    case "40001":
    case "40P01":
    case "55P03":
      return new HttpError(503, "DATABASE_BUSY", "Please try again later");
    case "57014":
      return new HttpError(503, "DATABASE_TIMEOUT", "Request took too long");
    case "53300":
    case "57P01":
      return new HttpError(
        503,
        "DATABASE_UNAVAILABLE",
        "Service temporarily unavailable",
      );
  }

  if (code?.startsWith("08") || isConnectionProblem(error)) {
    return new HttpError(
      503,
      "DATABASE_UNAVAILABLE",
      "Service temporarily unavailable",
    );
  }

  return undefined;
}
