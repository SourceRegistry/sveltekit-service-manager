import { describe, it, expect, afterEach } from "vitest";
import * as v from "valibot";
import { Router, ServiceManager, defineService, registerService, json } from "../src/lib/server/index.js";
import { createOpenAPIDocument, openAPIHandler } from "../src/lib/openapi/index.js";
import type { StandardSchemaV1 } from "../src/lib/server/index.js";

afterEach(() => ServiceManager.Reset());

/** A schema implementing Standard JSON Schema (like Zod 4.2+ / ArkType do). */
const withJSONSchema = <T>(json: Record<string, unknown>): StandardSchemaV1<T> & any => ({
    "~standard": {
        version: 1,
        vendor: "test",
        validate: (value: unknown) => ({ value: value as T }),
        jsonSchema: { input: () => ({ $schema: "https://json-schema.org/draft/2020-12/schema", ...json }) }
    }
});

const usersRouter = () =>
    Router()
        .GET("/users", { query: withJSONSchema({ type: "object", properties: { q: { type: "string" }, page: { type: "integer" } }, required: ["page"] }) }, () => json([]))
        .GET("/users/[id=integer]", { params: withJSONSchema({ type: "object", properties: { id: { type: "integer" } } }) }, () => json({}))
        .POST("/users", { body: withJSONSchema({ type: "object", properties: { name: { type: "string" } } }) }, () => json({}))
        .GET("/docs/[[lang]]", () => json({}))
        .GET("/files/[...path]", () => json({}))
        .action("/users/[id]/rename", async () => ({}))
        .use("/orgs/[org]", Router().GET("/", () => json({})));

describe("OpenAPI", () => {
    it("documents routes, params, query, bodies and validation errors", () => {
        const doc = createOpenAPIDocument({
            info: { title: "API", version: "1.0.0" },
            services: [defineService({ name: "users", route: usersRouter() })]
        });

        expect(doc.openapi).toBe("3.1.0");
        expect(doc.tags).toEqual([{ name: "users" }]);
        expect(Object.keys(doc.paths).sort()).toEqual([
            "/api/v1/services/users/docs",
            "/api/v1/services/users/docs/{lang}",
            "/api/v1/services/users/files/{path}",
            "/api/v1/services/users/orgs/{org}",
            "/api/v1/services/users/users",
            "/api/v1/services/users/users/{id}",
            "/api/v1/services/users/users/{id}/rename"
        ]);

        const list = doc.paths["/api/v1/services/users/users"].get;
        expect(list.parameters).toEqual([
            { name: "q", in: "query", required: false, schema: { type: "string" } },
            { name: "page", in: "query", required: true, schema: { type: "integer" } }
        ]);
        expect(list.responses["400"]).toBeDefined();

        const one = doc.paths["/api/v1/services/users/users/{id}"].get;
        expect(one.parameters).toEqual([{ name: "id", in: "path", required: true, schema: { type: "integer" } }]);

        const create = doc.paths["/api/v1/services/users/users"].post;
        expect(create.requestBody?.content["application/json"].schema).toEqual({
            type: "object",
            properties: { name: { type: "string" } }
        });

        const rename = doc.paths["/api/v1/services/users/users/{id}/rename"].post;
        expect(Object.keys(rename.requestBody!.content)).toEqual(["application/x-www-form-urlencoded", "multipart/form-data"]);
        expect(rename.responses["400"]).toBeUndefined();

        const org = doc.paths["/api/v1/services/users/orgs/{org}"].get;
        expect(org.parameters).toEqual([{ name: "org", in: "path", required: true, schema: { type: "string" } }]);

        const ids = Object.values(doc.paths).flatMap((ops) => Object.values(ops).map((op) => op.operationId));
        expect(new Set(ids).size).toBe(ids.length);
    });

    it("uses toJSONSchema for schemas without Standard JSON Schema", () => {
        const seen: unknown[] = [];
        const doc = createOpenAPIDocument({
            info: { title: "API", version: "1" },
            entryPoint: "/svc/",
            services: [defineService({ name: "v", route: Router().POST("/", { body: v.object({ a: v.string() }) }, () => json({})) })],
            toJSONSchema: (schema) => {
                seen.push(schema);
                return { type: "object", "x-from": "converter" };
            }
        });

        expect(seen).toHaveLength(1);
        expect(doc.paths["/svc/v"].post.requestBody?.content["application/json"].schema).toEqual({ type: "object", "x-from": "converter" });
    });

    it("falls back to an empty schema without a converter", () => {
        const doc = createOpenAPIDocument({
            info: { title: "API", version: "1" },
            services: [defineService({ name: "v", route: Router().POST("/", { body: v.object({ a: v.string() }) }, () => json({})) })]
        });
        expect(doc.paths["/api/v1/services/v"].post.requestBody?.content["application/json"].schema).toEqual({});
    });

    it("resolves registered services by name and skips non-router services", async () => {
        await registerService(defineService({ name: "named-openapi", route: Router().GET("/x", () => json({})) }));
        await registerService(defineService({ name: "fn-openapi", route: () => new Response("x") }));

        const doc = createOpenAPIDocument({ info: { title: "API", version: "1" }, services: ["named-openapi", "fn-openapi"] });
        expect(Object.keys(doc.paths)).toEqual(["/api/v1/services/named-openapi/x"]);

        expect(() => createOpenAPIDocument({ info: { title: "API", version: "1" }, services: ["missing-openapi"] })).toThrow(/not registered/);
    });

    it("serves the document from a SvelteKit handler", async () => {
        const handler = openAPIHandler({
            info: { title: "API", version: "1" },
            services: [defineService({ name: "h", route: Router().GET("/", () => json({})) })]
        });
        const res = await handler({} as any);
        expect(res.headers.get("content-type")).toContain("application/json");
        expect((await res.json()).paths["/api/v1/services/h"].get.operationId).toBe("h_get_root");
    });
});
