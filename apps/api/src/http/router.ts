import type { Permission } from "@paysync/core";
import { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import type { AppContext } from "../context.js";
import { badRequest } from "./errors.js";
import { assertSameOrigin, requireAdmin, requireUser, requireWorkspace, type AdminActor, type AdminPermission, type UserActor, type WorkspaceActor } from "./session.js";

type Method = "get" | "post" | "put" | "patch" | "delete";
type Shape = z.ZodType | undefined;
type Parsed<T extends Shape> = T extends z.ZodType ? z.infer<T> : undefined;

interface Definition<P extends Shape, Q extends Shape, B extends Shape> {
  summary: string;
  params?: P;
  query?: Q;
  body?: B;
  /** Success status. 204 sends no body. */
  status?: 200 | 201 | 202 | 204;
  before?: RequestHandler[];
}
interface Input<P extends Shape, Q extends Shape, B extends Shape> {
  req: Request; res: Response; params: Parsed<P>; query: Parsed<Q>; body: Parsed<B>;
}
interface Documented { method: Method; path: string; tag: string; access: string; definition: Definition<Shape, Shape, Shape> }

export const idParam = z.object({ id: z.uuid() });
export const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.uuid().optional(),
  order: z.enum(["asc", "desc"]).default("desc"),
});

/** Prisma arguments for a page plus one row, which tells whether another page exists. */
export const pageArgs = (page: { limit: number; cursor?: string | undefined }) => ({ take: page.limit + 1, ...(page.cursor && { cursor: { id: page.cursor }, skip: 1 }) });

export function toPage<T extends { id: string }, R>(rows: T[], limit: number, map: (row: T) => R): { data: R[]; nextCursor: string | null } {
  const page = rows.slice(0, limit);
  return { data: page.map(map), nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null };
}

function check<T extends Shape>(schema: T, value: unknown, where: string): Parsed<T> {
  if (!schema) return undefined as Parsed<T>;
  const result = schema.safeParse(value);
  if (result.success) return result.data as Parsed<T>;
  const fields = Object.fromEntries(result.error.issues.map((issue) => [issue.path.join(".") || where, issue.message]));
  throw badRequest("Some fields are invalid", fields);
}

/** Registers routes with validation and authorisation, and documents them from the same definition. */
export class Api {
  readonly router = Router();
  readonly documented: Documented[] = [];
  constructor(private readonly ctx: AppContext) {}

  private add<A, P extends Shape, Q extends Shape, B extends Shape>(
    access: string, authenticate: (req: Request) => Promise<A> | A, method: Method, path: string, tag: string,
    definition: Definition<P, Q, B>, handler: (actor: A, input: Input<P, Q, B>) => Promise<unknown>,
  ): void {
    this.documented.push({ method, path, tag, access, definition });
    this.router[method](path, ...(definition.before ?? []), async (req, res) => {
      // Authorise before validating, so an outsider learns nothing from field errors.
      const actor = await authenticate(req);
      const result = await handler(actor, {
        req, res, params: check(definition.params, req.params, "path") as Parsed<P>,
        query: check(definition.query, req.query, "query") as Parsed<Q>, body: check(definition.body, req.body ?? {}, "body") as Parsed<B>,
      });
      if (res.headersSent) return;
      const status = definition.status ?? 200;
      if (status === 204) res.status(204).end();
      else res.status(status).json(result);
    });
  }

  public<P extends Shape = undefined, Q extends Shape = undefined, B extends Shape = undefined>(method: Method, path: string, tag: string, definition: Definition<P, Q, B>, handler: (input: Input<P, Q, B>) => Promise<unknown>) {
    this.add("public", (req) => assertSameOrigin(this.ctx, req), method, path, tag, definition, (_actor, input) => handler(input));
  }
  user<P extends Shape = undefined, Q extends Shape = undefined, B extends Shape = undefined>(method: Method, path: string, tag: string, definition: Definition<P, Q, B>, handler: (actor: UserActor, input: Input<P, Q, B>) => Promise<unknown>) {
    this.add("session", (req) => requireUser(this.ctx, req), method, path, tag, definition, handler);
  }
  workspace<P extends Shape = undefined, Q extends Shape = undefined, B extends Shape = undefined>(permission: Permission, method: Method, path: string, tag: string, definition: Definition<P, Q, B>, handler: (actor: WorkspaceActor, input: Input<P, Q, B>) => Promise<unknown>) {
    this.add(permission, (req) => requireWorkspace(this.ctx, req, permission), method, path, tag, definition, handler);
  }
  admin<P extends Shape = undefined, Q extends Shape = undefined, B extends Shape = undefined>(permission: AdminPermission, method: Method, path: string, definition: Definition<P, Q, B>, handler: (actor: AdminActor, input: Input<P, Q, B>) => Promise<unknown>) {
    this.add("admin", (req) => requireAdmin(this.ctx, req, permission), method, path, "admin", definition, handler);
  }

  /** Admin routes are left out so the public document does not advertise them. */
  openApi() {
    const json = (schema: z.ZodType) => z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
    const parameters = (schema: Shape, location: "path" | "query") => {
      if (!schema) return [];
      const { properties = {}, required = [] } = json(schema);
      return Object.entries(properties).map(([name, property]) => ({ name, in: location, required: location === "path" || required.includes(name), schema: property }));
    };
    const paths: Record<string, Record<string, object>> = {};
    for (const { method, path, tag, access, definition } of this.documented) {
      if (access === "admin" || path.startsWith("/admin")) continue;
      const key = path.replace(/:(\w+)/g, "{$1}");
      (paths[key] ??= {})[method] = {
        tags: [tag], summary: definition.summary,
        ...(access !== "public" && access !== "session" && { description: `Requires the \`${access}\` permission.` }),
        security: access === "public" ? [] : access === "session" ? [{ session: [] }] : [{ apiKey: [] }, { session: [] }],
        parameters: [...parameters(definition.params, "path"), ...parameters(definition.query, "query")],
        ...(definition.body && { requestBody: { required: true, content: { "application/json": { schema: json(definition.body) } } } }),
        responses: { [definition.status ?? 200]: { description: "Success" }, default: { description: "Error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } },
      };
    }
    return {
      openapi: "3.1.0",
      info: { title: "PaySync API", version: "1.0.0", description: "Amounts ending in Minor are integers in the currency's ISO 4217 minor unit." },
      servers: [{ url: "/api/v1" }],
      paths,
      components: {
        securitySchemes: { apiKey: { type: "http", scheme: "bearer" }, session: { type: "apiKey", in: "cookie", name: "ps_session" } },
        schemas: { Error: { type: "object", required: ["error"], properties: { error: { type: "object", required: ["code", "message"], properties: { code: { type: "string" }, message: { type: "string" }, fields: { type: "object", additionalProperties: { type: "string" } } } } } } },
      },
    };
  }
}
