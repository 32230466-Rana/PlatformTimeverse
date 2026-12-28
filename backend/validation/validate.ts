import { z } from "zod";
import { HttpError } from "../errors/HttpError.ts";

export function parseInput<T extends z.ZodType>(
  schema: T,
  input: unknown
): z.output<T> {
  const result = schema.safeParse(input);

  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      field: issue.path.map(String).join(".") || "input",
      message: issue.message,
    }));

    throw new HttpError(
      400,
      "VALIDATION_ERROR",
      "Invalid request data",
      details
    );
  }

  return result.data;
}
