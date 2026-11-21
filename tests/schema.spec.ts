import { describe, it, expect, expectTypeOf } from "vitest";
import * as v from "valibot";
import { Action, Router, json, text, fail, type RouteOutput, type TypedResponse } from "../src/lib/server/index.js";

describe("route schemas (Standard Schema)", () => {
    const User = v.object({ name: v.pipe(v.string(), v.minLength(1)), age: v.number() });

    it("validates and types a JSON body", async () => {
        const router = Router().POST("/users", { body: User }, ({ body }) => {
            expectTypeOf(body).toEqualTypeOf<{ name: string; age: number }>();
            return json({ created: body.name });
        });

        const ok = await router.request("/users", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: "Ada", age: 36 })
        });
        expect(ok.status).toBe(200);
        expect(await ok.json()).toEqual({ created: "Ada" });
    });

    it("returns 400 with issues for an invalid body", async () => {
        const router = Router().POST("/users", { body: User }, () => new Response("never"));

        const res = await router.request("/users", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: "", age: "old" })
        });
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.message).toBe("Invalid request body");
        expect(body.part).toBe("body");
        expect(body.issues.map((i: any) => i.path?.[0])).toEqual(expect.arrayContaining(["name", "age"]));
    });

    it("returns 400 for malformed JSON", async () => {
        const router = Router().POST("/users", { body: User }, () => new Response("never"));
        const res = await router.request("/users", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{nope"
        });
        expect(res.status).toBe(400);
        expect((await res.json()).issues[0].message).toBe("Malformed JSON body");
    });

    it("parses form bodies into objects (repeated keys become arrays)", async () => {
        const Form = v.object({ title: v.string(), tag: v.array(v.string()) });
        const router = Router().POST("/form", { body: Form }, ({ body }) => json(body));

        const form = new FormData();
        form.set("title", "hello");
        form.append("tag", "a");
        form.append("tag", "b");

        const res = await router.request("/form", { method: "POST", body: form });
        expect(await res.json()).toEqual({ title: "hello", tag: ["a", "b"] });
    });

    it("validates and transforms query and params", async () => {
        const router = Router().GET(
            "/items/[id]",
            {
                params: v.object({ id: v.pipe(v.string(), v.transform(Number), v.number()) }),
                query: v.object({ limit: v.optional(v.pipe(v.string(), v.transform(Number)), "10") })
            },
            ({ params, query }) => {
                expectTypeOf(params.id).toEqualTypeOf<number>();
                expectTypeOf(query.limit).toEqualTypeOf<number>();
                return { id: params.id, limit: query.limit };
            }
        );

        expect(await (await router.request("/items/7?limit=3")).json()).toEqual({ id: 7, limit: 3 });
        expect(await (await router.request("/items/7")).json()).toEqual({ id: 7, limit: 10 });

        const bad = await router.request("/items/abc");
        expect(bad.status).toBe(400);
        expect((await bad.json()).part).toBe("params");
    });
});

describe("route return values", () => {
    it("sends plain data as JSON and undefined as 204", async () => {
        const router = Router()
            .GET("/data", () => ({ ok: true }))
            .GET("/async", async () => [1, 2])
            .DELETE("/thing", () => undefined);

        const data = await router.request("/data");
        expect(data.headers.get("content-type")).toBe("application/json");
        expect(await data.json()).toEqual({ ok: true });
        expect(await (await router.request("/async")).json()).toEqual([1, 2]);
        expect((await router.request("/thing", { method: "DELETE" })).status).toBe(204);
    });

    it("infers route outputs", () => {
        expectTypeOf<RouteOutput<TypedResponse<{ a: 1 }>>>().toEqualTypeOf<{ a: 1 }>();
        expectTypeOf<RouteOutput<Response>>().toEqualTypeOf<unknown>();
        expectTypeOf<RouteOutput<{ a: 1 }>>().toEqualTypeOf<{ a: 1 }>();
        expectTypeOf<RouteOutput<undefined>>().toEqualTypeOf<undefined>();
        // error helpers don't widen the success type
        expectTypeOf<RouteOutput<TypedResponse<{ a: 1 }> | TypedResponse<never>>>().toEqualTypeOf<{ a: 1 }>();
        expectTypeOf(text("x")).toEqualTypeOf<TypedResponse<string>>();
        expectTypeOf(fail({})).toEqualTypeOf<TypedResponse<never>>();
    });

    it("records a typed route map while chaining", () => {
        const child = Router().GET("/", () => json({ child: true }));
        const router = Router()
            .GET("/users/[id]", ({ params }) => json({ id: params.id }))
            .POST("/users", { body: v.object({ name: v.string() }) }, ({ body }) => json({ name: body.name }))
            .use("/nested/[org]", child);

        type Routes = NonNullable<(typeof router)["~types"]>["routes"];

        expectTypeOf<Routes["GET /users/[id]"]["params"]>().toEqualTypeOf<{ id: string }>();
        expectTypeOf<Routes["GET /users/[id]"]["output"]>().toEqualTypeOf<{ id: string }>();
        expectTypeOf<Routes["POST /users"]["body"]>().toEqualTypeOf<{ name: string }>();
        expectTypeOf<Routes["GET /nested/[org]"]["output"]>().toEqualTypeOf<{ child: boolean }>();
        expectTypeOf<Routes["GET /nested/[org]"]["params"]>().toEqualTypeOf<{} & { org: string }>();
    });

    it("types Action.success data for the client", () => {
        const router = Router().GET("/a", () => Action.success(200, { when: new Date() }));
        type Routes = NonNullable<(typeof router)["~types"]>["routes"];
        expectTypeOf<Routes["GET /a"]["output"]>().toEqualTypeOf<{ type: "success"; status: number; data: { when: Date } }>();
    });
});

describe("derive()", () => {
    type User = { id: string; role: "admin" | "user" };

    it("adds typed values to event.context", async () => {
        const router = Router()
            .derive(({ request }) => ({ requestId: request.headers.get("x-request-id") ?? "none" }))
            .derive(async ({ context, cookies }) => {
                expectTypeOf(context.requestId).toEqualTypeOf<string>();
                const session = cookies.get("session");
                if (!session) return json({ message: "Unauthorized" }, { status: 401 });
                return { user: { id: session, role: "user" } as User };
            })
            .GET("/me", ({ context }) => {
                expectTypeOf(context).toEqualTypeOf<{ requestId: string } & { user: User }>();
                return { id: context.user.id, requestId: context.requestId };
            });

        const ok = await router.request("/me", { headers: { cookie: "session=u1", "x-request-id": "r1" } });
        expect(await ok.json()).toEqual({ id: "u1", requestId: "r1" });

        const denied = await router.request("/me");
        expect(denied.status).toBe(401);
    });

    it("short-circuits on thrown error() and ignores empty returns", async () => {
        const { error: kitError } = await import("@sveltejs/kit");
        const router = Router()
            .derive(() => undefined)
            .derive(({ url }) => {
                if (url.searchParams.has("deny")) throw kitError(403, { message: "nope" });
            })
            .GET("/", ({ context }) => {
                expectTypeOf(context).toEqualTypeOf<{}>();
                return "ok";
            });

        expect(await (await router.request("/")).json()).toBe("ok");
        expect((await router.request("/?deny")).status).toBe(403);
    });

    it("passes context to nested routers typed with Router<Ctx>()", async () => {
        const admin = Router<{ user: User }>()
            .GET("/stats", ({ context }) => {
                expectTypeOf(context.user).toEqualTypeOf<User>();
                return { by: context.user.id };
            });

        const router = Router()
            .derive(() => ({ user: { id: "a1", role: "admin" } as User }))
            .use("/admin", admin);

        expect(await (await router.request("/admin/stats")).json()).toEqual({ by: "a1" });
    });

    it("gives handlers an empty context by default", async () => {
        const router = Router().GET("/", ({ context }) => context);
        expect(await (await router.request("/")).json()).toEqual({});
    });
});
