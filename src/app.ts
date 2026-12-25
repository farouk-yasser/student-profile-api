import express, { type ErrorRequestHandler, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import type { ProfileService } from "./profile-service.js";

const STUDENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_NOTE_LENGTH = 1000;

const UpdateBody = z.object({
  text: z
    .string({ required_error: "text is required", invalid_type_error: "text must be a string" })
    .trim()
    .min(1, "text must not be empty")
    .max(MAX_NOTE_LENGTH, `text must be at most ${MAX_NOTE_LENGTH} characters`),
});

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function sendError(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ error: { code, message } });
}

const asyncHandler =
  (fn: (req: Request, res: Response) => Promise<void>): RequestHandler =>
  (req, res, next: NextFunction) => {
    fn(req, res).catch(next);
  };

function requireStudentId(raw: string): string {
  if (!STUDENT_ID.test(raw)) {
    throw new HttpError(400, "invalid_student_id", "student id must be 1-64 letters, digits, '-' or '_'");
  }
  return raw;
}

export function createApp(service: ProfileService) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "16kb" }));

  // POST /students/:id/updates  -> add a note, returns what changed
  app.post(
    "/students/:id/updates",
    asyncHandler(async (req, res) => {
      const studentId = requireStudentId(req.params.id);

      const parsed = UpdateBody.safeParse(req.body);
      if (!parsed.success) {
        const message = parsed.error.issues[0]?.message ?? "invalid body";
        throw new HttpError(400, "validation_failed", message);
      }

      const result = await service.addUpdate(studentId, parsed.data.text);
      res.status(result.duplicate ? 200 : 201).json({ studentId, ...result });
    }),
  );

  // GET /students/:id/profile  -> current profile + recent change log
  app.get(
    "/students/:id/profile",
    asyncHandler(async (req, res) => {
      const studentId = requireStudentId(req.params.id);
      const profile = service.getProfile(studentId);
      if (!profile) {
        throw new HttpError(404, "student_not_found", `no student with id "${studentId}" yet`);
      }
      res.json(profile);
    }),
  );

  app.use((_req, res) => {
    sendError(res, 404, "not_found", "no such route");
  });

  // Central error handler: nothing should crash the process or leak a stack trace.
  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof HttpError) {
      return sendError(res, err.status, err.code, err.message);
    }
    const type = (err as { type?: string } | null)?.type;
    if (type === "entity.parse.failed") {
      return sendError(res, 400, "invalid_json", "request body is not valid JSON");
    }
    if (type === "entity.too.large") {
      return sendError(res, 413, "payload_too_large", "request body is too large");
    }
    console.error("[error]", err);
    return sendError(res, 500, "internal_error", "something went wrong on the server");
  };
  app.use(errorHandler);

  return app;
}
