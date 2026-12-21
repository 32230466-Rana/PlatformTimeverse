import type { ErrorRequestHandler, RequestHandler } from "express";
import { HttpError } from "../errors/HttpError.ts";
import {
  getBusinessMessage,
  getPgCode,
  isPgError,
  mapPgError,
} from "../errors/pgError.ts";

/** Errors raised by express.json() / body-parser, keyed by their `type`. */
const BODY_ERRORS: Record<string, HttpError> = {
  "entity.parse.failed": new HttpError(400, "INVALID_JSON", "Invalid JSON body"),
  "entity.too.large": new HttpError(
    413,
    "PAYLOAD_TOO_LARGE",
    "Request body is too large",
  ),
  "encoding.unsupported": new HttpError(
    415,
    "UNSUPPORTED_MEDIA_TYPE",
    "Unsupported content encoding",
  ),
  "charset.unsupported": new HttpError(
    415,
    "UNSUPPORTED_MEDIA_TYPE",
    "Unsupported charset",
  ),
  "request.aborted": new HttpError(400, "REQUEST_ABORTED", "Request was aborted"),
};

function fromBodyParser(error: unknown): HttpError | undefined {
  if (typeof error !== "object" || error === null) return undefined;

  if ("type" in error && typeof error.type === "string") {
    const known = BODY_ERRORS[error.type];
    if (known) return known;
  }

  // Other client errors from body-parser / http-errors (4xx, safe to expose).
  if ("status" in error && typeof error.status === "number") {
    if (error.status >= 400 && error.status < 500 && "expose" in error && error.expose === true) {
      return new HttpError(error.status, "BAD_REQUEST", "Invalid request");
    }
  }
  return undefined;
}

/** The "at ..." lines of a stack, without the message line. */
function stackFrames(error: unknown): string | undefined {
  if (!(error instanceof Error) || !error.stack) return undefined;
  return error.stack
    .split("\n")
    .filter((line) => /^\s+at /.test(line))
    .slice(0, 8)
    .join("\n");
}

/** Responds with a JSON 404 for unknown routes. Mount after all routes. */
export const notFoundMiddleware: RequestHandler = (_req, _res, next) => {
  next(new HttpError(404, "NOT_FOUND", "Route not found"));
};

/**
 * The single place that turns errors into JSON responses:
 * `{ error, code, details? }`. Mount last, after notFoundMiddleware.
 * Anything it does not recognise becomes a generic 500.
 */
export const errorMiddleware: ErrorRequestHandler = (error: unknown, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  const handled =
    error instanceof HttpError
      ? error
      : (fromBodyParser(error) ?? mapPgError(error));

  const status = handled?.statusCode ?? 500;

  if (status >= 500) {
    // Server-side log only: never the body, query, headers, or pg message/detail.
    console.error("Request failed", {
      method: req.method,
      path: req.path,
      status,
      code: handled?.code ?? "INTERNAL_SERVER_ERROR",
      errorType: error instanceof Error ? error.name : typeof error,
      pgCode: getPgCode(error),
      pgConstraint: isPgError(error) ? error.constraint : undefined,
      // P0001 messages are short rule names written by us, e.g. "overlap".
      businessError: getBusinessMessage(error),
      // Stack frames only (no message line, which can echo user input).
      stack: !isPgError(error) ? stackFrames(error) : undefined,
    });
  }

  if (!handled || status >= 500) {
    // Never reveal the original text, code or details of a server error.
    const busy = status === 503;
    res.status(status).json({
      error: busy ? "Service temporarily unavailable" : "An unexpected error occurred",
      code: handled?.code ?? "INTERNAL_SERVER_ERROR",
    });
    return;
  }

  res.status(status).json({
    error: handled.message,
    code: handled.code,
    ...(handled.details ? { details: handled.details } : {}),
  });
};
