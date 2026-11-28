import { describe, it, expect, expectTypeOf, afterEach, vi } from "vitest";
import * as v from "valibot";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("$app/env/public", () => ({ env: {} }));

import { Router, ServiceManager, defineService, registerService, json, text } from "../src/lib/server/index.js";
import { createOpenAPIDocument } from "../src/lib/openapi/index.js";
import { resolveOpenAPIOptions, serviceManager } from "../src/lib/vite/index.js";

afterEach(async () => {
    ServiceManager.Configure({ openapi: false });
    await ServiceManager.Reset();
});

const info = { title: "API", version: "1.0.0" };
const uid = (prefix: string) => `${prefix}-${Math.random().toString(16).slice(2)}`;

/** A SvelteKit event for a route file whose route id is `routeId` (with a `[...catch]`). */
const event = (pathname: string, routeId: string, params: Record<string, string> = {}, method = "GET") => {
    const url = new URL(`http://local${pathname}`);
    return {
        request: new Request(url, { method }),
        url,
        params,
        route: { id: routeId },
        locals: {},
        platform: {},
        cookies: { get: () => undefined, getAll: () => [], set() {}, delete() {}, serialize: () => "" },
        fetch: globalThis.fetch,
        getClientAddress: () => "127.0.0.1",
        setHeaders: () => {}
    } as any;
};

const zoneSchema = { type: "object", properties: { name: { type: "string" } }, required: ["name"] };

const apiRouter = () =>
    Router()
        .GET("/health", { openapi: { summary: "Health check", security: [], responses: { "200": "Healthy" } } }, () => json({ ok: true }))
        .GET(
            "/zones",
            {
                openapi: {
                    summary: "List zones",
                    description: "Zones the token may read.",
                    tags: ["Zones"],
                    responses: {
                        "200": { description: "The zones", schema: { type: "array", items: { $ref: "#/components/schemas/Zone" } } },
                        "401": { description: "Missing or invalid token", schema: v.object({ message: v.string() }) }
                    }
                }
            },
            () => json([])
        )
        .POST(
            "/zones",
            {
                openapi: {
                    operationId: "createZone",
                    tags: ["Zones"],
                    body: { schema: zoneSchema, description: "The zone", contentType: ["application/json", "text/plain"] },
                    responses: { "201": "Created" }
                }
            },
            async ({ request }) => text(await request.text())
        )
        .GET("/docs/[[lang]]", { openapi: { operationId: "docs", deprecated: true } }, () => json({}))
        .GET("/internal", { openapi: { hidden: true } }, () => json({}))
        .PUT(
            "/zones/[zone]",
            { body: v.object({ name: v.string() }), openapi: { body: { schema: zoneSchema, description: "Replacement" }, responses: { "400": "Bad zone" } } },
            () => json({})
        );

describe("OpenAPI route docs", () => {
    const build = (extra: Partial<Parameters<typeof createOpenAPIDocument>[0]> = {}) =>
        createOpenAPIDocument({
            info,
            services: [{ service: defineService({ name: "api", route: apiRouter() }), path: "/api/v1", tag: "API" }],
            ...extra
        });

    it("mounts a service at a path of its own", () => {
        expect(Object.keys(build().paths).sort()).toEqual([
            "/api/v1/docs",
            "/api/v1/docs/{lang}",
            "/api/v1/health",
            "/api/v1/zones",
            "/api/v1/zones/{zone}"
        ]);
        expect(build().paths["/api/v1/health"].get.tags).toEqual(["API"]);
    });

    it("documents summaries, descriptions, tags, responses and security", () => {
        const doc = build();
        const health = doc.paths["/api/v1/health"].get;
        expect(health).toMatchObject({ summary: "Health check", security: [], responses: { "200": { description: "Healthy" } } });

        const list = doc.paths["/api/v1/zones"].get;
        expect(list.tags).toEqual(["Zones"]);
        expect(list.description).toBe("Zones the token may read.");
        expect(list.responses["200"].content?.["application/json"].schema).toEqual({
            type: "array",
            items: { $ref: "#/components/schemas/Zone" }
        });
        // A Standard Schema without JSON Schema support and no converter documents as `{}`.
        expect(list.responses["401"]).toEqual({ description: "Missing or invalid token", content: { "application/json": { schema: {} } } });
        expect(list.responses["200"]).not.toHaveProperty("Successful response");
    });

    it("documents bodies of routes that parse them by hand", () => {
        const create = build().paths["/api/v1/zones"].post;
        expect(create.operationId).toBe("createZone");
        expect(create.requestBody).toEqual({
            required: true,
            description: "The zone",
            content: { "application/json": { schema: zoneSchema }, "text/plain": { schema: zoneSchema } }
        });
        expect(create.responses).toEqual({ "201": { description: "Created" } });
    });

    it("prefers the body schema, keeps documented 400s and names optional-segment variants", () => {
        const doc = build();
        const put = doc.paths["/api/v1/zones/{zone}"].put;
        expect(put.requestBody?.description).toBe("Replacement");
        expect(put.requestBody?.content["application/json"].schema).toEqual({});
        expect(put.responses["400"]).toEqual({ description: "Bad zone" });

        expect(doc.paths["/api/v1/docs"].get).toMatchObject({ operationId: "docs", deprecated: true });
        expect(doc.paths["/api/v1/docs/{lang}"].get.operationId).toBe("docs_lang");
    });

    it("leaves hidden routes out", () => {
        expect(build().paths["/api/v1/internal"]).toBeUndefined();
    });

    it("copies components, security, tags and externalDocs", () => {
        const doc = build({
            components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } }, schemas: { Zone: zoneSchema } },
            security: [{ bearer: [] }],
            tags: [{ name: "Zones", description: "DNS zones" }],
            externalDocs: { url: "https://example.com/docs" }
        });
        expect(doc.security).toEqual([{ bearer: [] }]);
        expect(doc.components?.schemas).toEqual({ Zone: zoneSchema });
        expect(doc.tags).toEqual([{ name: "Zones", description: "DNS zones" }, { name: "API" }]);
        expect(doc.externalDocs).toEqual({ url: "https://example.com/docs" });
    });

    it("keeps the handler types of the schemas", () => {
        Router()
            .POST("/a", { body: v.object({ name: v.string() }), openapi: { summary: "A" } }, ({ body }) => {
                expectTypeOf(body).toEqualTypeOf<{ name: string }>();
                return json({});
            })
            .POST("/b", { openapi: { summary: "B" } }, (event) => {
                expectTypeOf(event).not.toHaveProperty("body");
                return json({});
            });
    });

    it("adds no validation for docs alone", async () => {
        const res = await apiRouter().request("/zones", { method: "POST", body: "{not json" });
        expect(res.status).toBe(200);
        expect(await res.text()).toBe("{not json");
    });
});

describe("OpenAPI from a gateway", () => {
    it("serves a single-service mount's document next to its routes", async () => {
        const service = defineService({ name: uid("api"), route: apiRouter() });
        const { endpoint } = ServiceManager.Base(() => service, { access: [service.name as any], openapi: { info } });

        const res = await endpoint.GET(event("/api/v1/openapi.json", "/(protected)/api/v1/[...catch]", { catch: "openapi.json" }));
        const doc = await res.json();
        expect(res.status).toBe(200);
        expect(doc.info).toEqual(info);
        expect(Object.keys(doc.paths)).toContain("/api/v1/zones");

        // Other paths still reach the service.
        const health = await endpoint.GET(event("/api/v1/health", "/(protected)/api/v1/[...catch]", { catch: "health" }));
        expect(await health.json()).toEqual({ ok: true });
    });

    it("documents the services a [service_name] gateway exposes", async () => {
        const exposed = uid("users");
        const hidden = uid("billing");
        await registerService(defineService({ name: exposed, route: Router().GET("/me", () => json({})) }));
        await registerService(defineService({ name: hidden, route: Router().GET("/invoices", () => json({})) }));

        const { endpoint } = ServiceManager.Base({ accessKey: uid("gw"), access: [exposed as any], openapi: { info } });
        const res = await endpoint.GET(
            event("/api/v1/services/openapi.json", "/api/v1/services/[service_name]/[...catch]", { service_name: "openapi.json", catch: "" })
        );
        expect(Object.keys((await res.json()).paths)).toEqual([`/api/v1/services/${exposed}/me`]);
    });

    it("uses the app-wide settings, merged with a gateway's own and switched off with false", async () => {
        const service = defineService({ name: uid("api"), route: apiRouter() });
        ServiceManager.Configure({ openapi: { info, path: "spec.json" } });
        ServiceManager.Configure({ openapi: { security: [{ bearer: [] }] } });

        const shared = ServiceManager.Base(() => service, { access: [service.name as any] }).endpoint;
        const doc = await (await shared.GET(event("/api/spec.json", "/api/[...catch]", { catch: "spec.json" }))).json();
        expect(doc.info).toEqual(info);
        expect(doc.security).toEqual([{ bearer: [] }]);

        const renamed = ServiceManager.Base(() => service, { access: [service.name as any], openapi: { path: "docs.json" } }).endpoint;
        expect((await renamed.GET(event("/api/docs.json", "/api/[...catch]", { catch: "docs.json" }))).status).toBe(200);

        // `false` leaves the request to the service, which has no such route.
        const off = ServiceManager.Base(() => service, { access: [service.name as any], openapi: false }).endpoint;
        await expect(off.GET(event("/api/spec.json", "/api/[...catch]", { catch: "spec.json" }))).rejects.toMatchObject({ status: 404 });
    });

    it("keeps a service that isn't exposed private", async () => {
        const service = defineService({ name: uid("api"), route: apiRouter() });
        const { endpoint } = ServiceManager.Base(() => service, { accessKey: uid("gw"), openapi: { info } });
        await expect(endpoint.GET(event("/api/openapi.json", "/api/[...catch]", { catch: "openapi.json" }))).rejects.toMatchObject({ status: 403 });
    });

    it("only answers GET and HEAD", async () => {
        const service = defineService({ name: uid("api"), route: apiRouter() });
        const { endpoint } = ServiceManager.Base(() => service, { access: [service.name as any], openapi: { info } });
        // The service has no POST /openapi.json route.
        await expect(endpoint.POST(event("/api/openapi.json", "/api/[...catch]", { catch: "openapi.json" }, "POST"))).rejects.toMatchObject({ status: 404 });
        const head = await endpoint.HEAD(event("/api/openapi.json", "/api/[...catch]", { catch: "openapi.json" }, "HEAD"));
        expect(head.status).toBe(200);
    });
});

describe("Vite plugin openapi option", () => {
    it("fills info from package.json", async () => {
        const root = await mkdtemp(join(tmpdir(), "ssm-openapi-"));
        await writeFile(join(root, "package.json"), JSON.stringify({ name: "my-app", version: "2.3.4" }));
        expect(await resolveOpenAPIOptions(root, true)).toEqual({ info: { title: "my-app", version: "2.3.4" } });
        expect(await resolveOpenAPIOptions(root, { path: "spec.json", info: { title: "Mine" } })).toEqual({
            path: "spec.json",
            info: { title: "Mine", version: "2.3.4" }
        });
        expect(await resolveOpenAPIOptions(root, false)).toBeUndefined();
    });

    it("configures it from the virtual module", async () => {
        const root = await mkdtemp(join(tmpdir(), "ssm-openapi-"));
        await writeFile(join(root, "package.json"), JSON.stringify({ name: "my-app", version: "1.0.0" }));
        const plugin = serviceManager({ openapi: { path: "spec.json" } }) as any;
        plugin.configResolved({ root });
        const code: string = await plugin.load("\0virtual:service-manager");
        expect(code).toContain("import { ServiceManager } from '@sourceregistry/sveltekit-service-manager';");
        expect(code).toContain(`ServiceManager.Configure({ openapi: {"path":"spec.json","info":{"title":"my-app","version":"1.0.0"}} });`);
        expect(code).toContain("import.meta.glob(");

        const plain = serviceManager() as any;
        plain.configResolved({ root });
        expect(await plain.load("\0virtual:service-manager")).not.toContain("Configure");
    });
});
