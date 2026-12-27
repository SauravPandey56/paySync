import type { ErrorRequestHandler } from "express";
import * as Sentry from "@sentry/node";
import { z } from "zod";

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly fields?: Record<string, string>) {
    super(message);
  }
}
export const badRequest = (message: string, fields?: Record<string, string>) => new HttpError(400, "invalid_request", message, fields);
export const unauthorized = (message = "Sign in to continue") => new HttpError(401, "unauthenticated", message);
export const forbidden = (message = "You do not have permission to do this") => new HttpError(403, "forbidden", message);
export const notFound = (what = "Resource") => new HttpError(404, "not_found", `${what} not found`);
export const conflict = (message: string) => new HttpError(409, "conflict", message);
export const planLimit = (message: string) => new HttpError(402, "plan_limit", message);

const bodyParserError = z.object({ status: z.number().int().min(400).max(499), type: z.string() });

export const errorHandler: ErrorRequestHandler = (error: unknown, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message, ...(error.fields && { fields: error.fields }) } });
    return;
  }
  const parser = bodyParserError.safeParse(error);
  if (parser.success) {
    const tooLarge = parser.data.type === "entity.too.large";
    res.status(parser.data.status).json({ error: { code: tooLarge ? "payload_too_large" : "invalid_request", message: tooLarge ? "Request body is too large" : "Request body could not be read" } });
    return;
  }
  req.log.error({ err: error }, "unhandled error");
  Sentry.captureException(error);
  res.status(500).json({ error: { code: "internal", message: "Something went wrong on our side", requestId: String(req.id) } });
};
