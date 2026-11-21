import { describe, it, expect, expectTypeOf, vi, afterEach } from "vitest";
import * as v from "valibot";

vi.mock("$app/env/public", () => ({
    PUBLIC_SERVICE_ENTRYPOINT: "/api/v1/services"
}));

import { Router, defineService, json } from "../src/lib/server/index.js";
import { Service, ServiceError, fillServicePath, toServiceSearch } from "../src/lib/client/index.js";

const usersRouter = Router()
    .GET("/users", { query: v.object({ q: v.optional(v.string()), page: v.optional(v.string()) }) }, ({ query }) =>
        json({ users: [] as { id: string; name: string }[], q: query.q })
    )
    .GET("/users/[id]", ({ params }) => json({ id: params.id, name: "Ada" }))
    .POST("/users", { body: v.object({ name: v.string() }) }, ({ body }) => ({ id: "1", name: body.name }))
    .DELETE("/users/[id]", () => undefined)
    .GET("/files/[...path]", ({ params }) => json({ path: params.path }))
    .GET("/docs/[[lang]]", ({ params }) => json({ lang: params.lang }))
    .action("/users/[id]/rename", async () => ({ renamed: true }))
    .use("/orgs/[org]", Router().GET("/", ({ params }) => json({ org: (params as any).org as string })));

const typedUsers = defineService({ name: "typed-users", route: usersRouter });

declare global {
    namespace App {
        interface Services {
            "typed-users": typeof typedUsers;
        }
    }
}

const nativeFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = nativeFetch;
});

/** Route the client's fetches straight into the router. */
const wireToRouter = () => {
    const calls: { url: string; init: RequestInit }[] = [];
    globalThis.fetch = vi.fn(async (url: any, init: any = {}) => {
        calls.push({ url: String(url), init });
        const path = String(url).replace("/api/v1/services/typed-users", "") || "/";
        return usersRouter.request(path, init);
    }) as any;
    return calls;
};

describe("typed client", () => {
    it("fills params, query and JSON bodies, and returns typed results", async () => {
        const calls = wireToRouter();
        const users = Service("typed-users");

        const one = await users.get("/users/[id]", { params: { id: "a b" } });
        expectTypeOf(one).toEqualTypeOf<{ id: string; name: string }>();
        expect(one).toEqual({ id: "a b", name: "Ada" });
        expect(calls[0].url).toBe("/api/v1/services/typed-users/users/a%20b");
        expect(calls[0].init.method).toBe("GET");

        const list = await users.get("/users", { query: { q: "ada" } });
        expectTypeOf(list.q).toEqualTypeOf<string | undefined>();
        expect(list).toEqual({ users: [], q: "ada" });
        expect(calls[1].url).toBe("/api/v1/services/typed-users/users?q=ada");

        const created = await users.post("/users", { body: { name: "Grace" } });
        expectTypeOf(created).toEqualTypeOf<{ id: string; name: string }>();
        expect(created).toEqual({ id: "1", name: "Grace" });

        const removed = await users.delete("/users/[id]", { params: { id: "1" } });
        expectTypeOf(removed).toEqualTypeOf<undefined>();
        expect(removed).toBeUndefined();
    });

    it("handles rest, optional and prefixed params", async () => {
        const calls = wireToRouter();
        const users = Service("typed-users");

        expect(await users.get("/files/[...path]", { params: { path: "a b/c" } })).toEqual({ path: "a b/c" });
        expect(calls[0].url).toBe("/api/v1/services/typed-users/files/a%20b/c");

        expect(await users.get("/docs/[[lang]]")).toEqual({});
        expect(calls[1].url).toBe("/api/v1/services/typed-users/docs");
        expect(await users.get("/docs/[[lang]]", { params: { lang: "en" } })).toEqual({ lang: "en" });

        const org = await users.get("/orgs/[org]", { params: { org: "acme" } });
        expectTypeOf(org).toEqualTypeOf<{ org: string }>();
        expect(org).toEqual({ org: "acme" });
    });

    it("decodes action results", async () => {
        wireToRouter();
        const users = Service("typed-users");
        const form = new FormData();
        form.set("name", "x");

        const result = await users.post("/users/[id]/rename", { params: { id: "1" }, body: form });
        expectTypeOf(result.data).toEqualTypeOf<{ renamed: boolean }>();
        expect(result).toEqual({ type: "success", status: 200, data: { renamed: true } });
    });

    it("rejects with ServiceError on validation failures", async () => {
        wireToRouter();
        const users = Service("typed-users");

        // @ts-expect-error name must be a string
        const failing = users.post("/users", { body: { name: 1 } });
        await expect(failing).rejects.toBeInstanceOf(ServiceError);
        await expect(failing).rejects.toMatchObject({ code: 400, data: { part: "body" } });
    });

    it("rejects unknown paths and missing params at the type level", () => {
        const users = Service("typed-users");
        // @ts-expect-error not a registered GET path
        void (() => users.get("/nope"));
        // @ts-expect-error params are required for '/users/[id]'
        void (() => users.get("/users/[id]"));
        // @ts-expect-error body is required
        void (() => users.post("/users"));
        // @ts-expect-error POST route is not a GET route
        void (() => users.get("/users/[id]/rename", { params: { id: "1" } }));
    });

    it("falls back to loose typing for services without a typed router", async () => {
        globalThis.fetch = vi.fn(async () => Response.json({ ok: true })) as any;
        const loose = Service("ping");
        const out = await loose.get("/anything/[x]", { params: { x: "1" }, query: { a: [1, 2] } });
        expectTypeOf(out).toBeAny();
        expect(globalThis.fetch).toHaveBeenCalledWith("/api/v1/services/ping/anything/1?a=1&a=2", expect.any(Object));
    });
});

describe("client path helpers", () => {
    it("fillServicePath() fills, encodes and validates params", () => {
        expect(fillServicePath("/", {})).toBe("");
        expect(fillServicePath("/a/[id=integer]/[[tab]]", { id: 5 })).toBe("/a/5");
        expect(() => fillServicePath("/a/[id]", {})).toThrow(/Missing route param "id"/);
    });

    it("toServiceSearch() serializes objects and URLSearchParams", () => {
        expect(toServiceSearch({ a: 1, b: undefined, c: ["x", "y"], d: false })).toBe("?a=1&c=x&c=y&d=false");
        expect(toServiceSearch(new URLSearchParams({ z: "1" }))).toBe("?z=1");
        expect(toServiceSearch({})).toBe("");
    });
});
