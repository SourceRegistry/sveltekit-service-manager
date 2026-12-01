<div align="center">

# @sourceregistry/sveltekit-service-manager

**A small service gateway, router, and client for SvelteKit backends**

[![npm version](https://img.shields.io/npm/v/@sourceregistry/sveltekit-service-manager?style=flat-square&color=f96743)](https://www.npmjs.com/package/@sourceregistry/sveltekit-service-manager)
[![npm downloads](https://img.shields.io/npm/dm/@sourceregistry/sveltekit-service-manager?style=flat-square)](https://www.npmjs.com/package/@sourceregistry/sveltekit-service-manager)
[![license](https://img.shields.io/npm/l/@sourceregistry/sveltekit-service-manager?style=flat-square)](./LICENSE)
[![SvelteKit](https://img.shields.io/badge/SvelteKit-%5E3-FF3E00?style=flat-square&logo=svelte&logoColor=white)](https://kit.svelte.dev)
[![issues](https://img.shields.io/github/issues/SourceRegistry/sveltekit-service-manager?style=flat-square)](https://github.com/SourceRegistry/sveltekit-service-manager/issues)

Expose modular backend services through versioned SvelteKit gateway routes. Keep service routing, lifecycle, internal calls, browser calls, and optional Node middleware adapters in one small package.

[Docs](https://sourceregistry.github.io/sveltekit-service-manager/) | [npm](https://www.npmjs.com/package/@sourceregistry/sveltekit-service-manager) | [Issues](https://github.com/SourceRegistry/sveltekit-service-manager/issues)

</div>

---

## Installation

```sh
npm install @sourceregistry/sveltekit-service-manager
```

**Peer dependencies:** `@sveltejs/kit ^3.0.0`, `svelte ^5.57.1` (Node `>=22.17`)

In this repository examples may import from `#lib/server/index.js`. In applications, import from `@sourceregistry/sveltekit-service-manager`.

---

## Overview

```ts
// src/routes/api/v1/services/[service_name]/[...catch]/+server.ts
import { createGateway } from '@sourceregistry/sveltekit-service-manager';

const { endpoint } = createGateway({
    accessKey: 'api:v1',
    access: ['ping', 'users'],
});

export const { fallback } = endpoint;
```

```ts
// src/lib/server/services/ping.service.ts
import { Action, Router, defineService, registerService } from '@sourceregistry/sveltekit-service-manager';

const router = Router()
    .GET('/health', () => Action.success(200, { ok: true }))
    .GET('/echo/[message]', ({ params }) => Action.success(200, { message: params.message }));

const service = defineService({
    name: 'ping',
    route: router,
});

export type PingService = typeof service;

export default registerService(service, import.meta);
```

```ts
// src/app.d.ts
import type { PingService } from '$lib/server/services/ping.service';

declare global {
    namespace App {
        interface Services {
            ping: PingService;
        }
    }
}
```

This exposes:

```txt
/api/v1/services/ping/health
/api/v1/services/ping/echo/hello
```

### Optional: let the Vite plugin wire it up

Without the plugin, every service must be imported somewhere, for example in `hooks.server.ts`, and added to `App.Services` by hand. The plugin does both:

```ts
// vite.config.ts
import { sveltekit } from '@sveltejs/kit/vite';
import { serviceManager } from '@sourceregistry/sveltekit-service-manager/vite';
import { defineConfig } from 'vite';

export default defineConfig({
    plugins: [sveltekit(), serviceManager()],
});
```

```ts
// src/hooks.server.ts
import 'virtual:service-manager'; // registers every src/lib/server/services/**/*.service.{ts,js}
```

The plugin writes `App.Services` for each discovered service to `src/service-manager.d.ts`. With it, you can drop the hand-written `App.Services` entries and the `export type PingService` lines. See [Vite Plugin](#vite-plugin).

---

## Core API

Import server utilities from `@sourceregistry/sveltekit-service-manager` or `@sourceregistry/sveltekit-service-manager/server`.

### `createGateway` / `ServiceManager.Base`

Creates SvelteKit request handlers for a gateway route. The default selector reads `event.params.service_name`, which matches `[service_name]`.

```ts
import { createGateway, ServiceManager } from '@sourceregistry/sveltekit-service-manager';

const { endpoint, access } = createGateway({
    accessKey: 'public',
    access: ['ping', 'status'],
    // optional: pick the service from somewhere else
    selector: ServiceManager.ServiceSelector.query('service'),
});

export const { fallback } = endpoint;

// later, replace the allow-list
access('ping');
```

`createGateway(options)` and `ServiceManager.Base(options)` do the same thing. The older `ServiceManager.Base(selector, { accessKey })` signature still works.

`endpoint.fallback` handles every HTTP method, including `OPTIONS`. Per-method handlers (`endpoint.GET`, `endpoint.POST`, and so on) are still available if you want to expose only some methods.

Use a stable `accessKey` for each gateway. Allow-lists are stored on the singleton service manager so they survive Vite HMR recreations.

Requests for unknown services and blocked services both fail as inaccessible. This avoids exposing which service names are registered.

### `defineService` / `registerService`

`defineService` is an identity helper. It infers the service's exact type, including the literal `name` and the `local` signature, for `App.Services`. `registerService` (the same as `ServiceManager.Load`) registers the service and wires Vite HMR cleanup when `import.meta` is passed.

```ts
import { Router, defineService, registerService } from '@sourceregistry/sveltekit-service-manager';

const service = defineService({
    name: 'users',
    route: Router().GET('/me', ({ locals }) => Response.json({ user: locals.user })),
    local: (id: string) => db.users.find(id),
    cleanup: async () => {
        // close timers, workers, sockets, or pools owned by this service
    },
});

export type UsersService = typeof service;

export default registerService(service, import.meta);
```

During HMR, `cleanup()` runs, router routes are reset, the old service is unregistered, and the updated module can register fresh handlers.

### `Router`

Creates a service-relative router. Routes use SvelteKit's segment syntax, and `params` is typed from the path:

| Segment | Example | `params` type |
| --- | --- | --- |
| static | `/health` | none |
| `[param]` | `/users/[id]` | `id: string` |
| `[[param]]` | `/docs/[[lang]]` | `lang?: string` (`undefined` when absent) |
| `[...rest]` | `/files/[...path]` | `path: string` (unsplit, e.g. `a/b/c`) |
| `[param=matcher]` | `/items/[id=integer]` | `id: string` (only matches if the matcher accepts it) |

```ts
import { Action, Router } from '@sourceregistry/sveltekit-service-manager';

export const router = Router()
    .GET('/health', () => Action.success(200, { ok: true }))
    .POST('/users/[id]', ({ params }) => Action.success(200, { updated: params.id }))
    .GET('/files/[...path]', ({ params }) => Action.success(200, { path: params.path }));
```

More specific routes win, regardless of registration order: static segments beat matcher params, which beat plain params, which beat optional and rest params.

Supported methods: `GET`, `PUT`, `POST`, `DELETE`, `HEAD`, `PATCH`, `OPTIONS`. `USE(path, handler, methods?)` registers one handler for multiple methods (all by default); `USE(path, schemas, handler, methods?)` adds schemas and `openapi` docs that apply to each of them. Like SvelteKit, a `HEAD` request with no `HEAD` route is answered by the matching `GET` route, without a body. A path that exists under other methods gets `405` with an `Allow` header, and `OPTIONS` gets `204` with `Allow`.

### Param matchers

Register matchers once, for example in `hooks.server.ts`. You can reuse SvelteKit's `src/params` directory:

```ts
import { registerParamMatchers } from '@sourceregistry/sveltekit-service-manager';

// reuse the app's src/params/*.ts matchers (file name = matcher name)
registerParamMatchers(import.meta.glob('/src/params/*.{ts,js}', { eager: true }));

// or define them inline
registerParamMatchers({ integer: (param) => /^\d+$/.test(param) });
```

Matchers also work in nested router prefixes, e.g. `.use('/users/[id=integer]', users)`. A route that uses an unregistered matcher throws when it is matched.

### Return values

A handler can return:

- a `Response`;
- plain data, which is sent as JSON;
- nothing, which sends `204 No Content`.

```ts
const router = Router()
    .GET('/me', ({ locals }) => ({ id: locals.user.id }))   // JSON
    .DELETE('/me/session', ({ cookies }) => { cookies.delete('session', { path: '/' }); }) // 204
    .GET('/report', () => file(csv, { mode: 'attachment', filename: 'report.csv' }));
```

`json()`, `text()`, `html()` and `Action.success()` return a `TypedResponse<T>`, a normal `Response` that also carries its body type for the [typed client](#typed-client). Error helpers (`fail()`, `error()`, `Action.fail()`) return `TypedResponse<never>`, so they don't widen a route's output type.

### Validation

Pass schemas as the second argument to validate `params`, `query` and `body` before the handler runs. Any [Standard Schema](https://standardschema.dev) library works, such as Zod, Valibot or ArkType. The handler gets the typed, transformed values:

```ts
import * as v from 'valibot';

const router = Router().POST(
    '/users/[id]',
    {
        params: v.object({ id: v.pipe(v.string(), v.transform(Number)) }),
        query: v.object({ notify: v.optional(v.picklist(['yes', 'no'])) }),
        body: v.object({ name: v.string(), email: v.pipe(v.string(), v.email()) }),
    },
    ({ params, query, body }) => {
        // params.id: number, query.notify: 'yes' | 'no' | undefined, body: { name, email }
        return json({ updated: params.id });
    },
);
```

- `query` is validated as an object; repeated keys become arrays.
- `body` is read according to its content type. JSON is parsed. Form data (urlencoded or multipart) becomes an object where repeated keys are arrays and files stay `File`s. Anything else is read as text.
- A request that fails validation gets a `400` JSON response without calling the handler: `{ message, part: 'params' | 'query' | 'body', issues: [{ message, path }] }`.

Reading the body consumes `request`. Use `event.body` in validated handlers.

### Form actions and `use:enhance`

`router.action(path, handler)` registers a POST handler that works like a SvelteKit form action. `Action.*` responses use SvelteKit's `ActionResult` wire format, so a service route can be the target of a form with `use:enhance`:

```ts
// service
import { fail } from '@sveltejs/kit'; // kit's fail(status, data), not this package's fail(data, init)
import { Router } from '@sourceregistry/sveltekit-service-manager';

const router = Router().action('/todos', async ({ request }) => {
    const data = await request.formData();
    const title = data.get('title');
    if (!title) return fail(400, { missing: true });
    return { created: await createTodo(String(title)) };
});
```

```svelte
<script>
    import { enhance } from '$app/forms';
    import { Service } from '@sourceregistry/sveltekit-service-manager/client';

    const todos = Service('todos');
</script>

<form method="POST" action={todos.route('/todos')} use:enhance>
    <input name="title" />
</form>
```

Returned data, `fail(...)`, thrown `error(...)` and `redirect(...)` all reach `enhance` and `applyAction` like they would from a `+page.server.ts` action. `deserialize` from `$app/forms` parses these responses too.

### Nested routers

```ts
const users = Router().GET('/profile', ({ params }) => Action.success(200, { userId: params.id }));

const api = Router().use('/users/[id]', users);
```

`/users/42/profile` reaches the nested router with `params.id === '42'`.

### Typed context with `derive`

`derive(fn)` runs before dispatch and merges whatever object it returns into `event.context`. Handlers registered after it see those keys in their types, so no `as any` is needed:

```ts
const router = Router()
    .derive(async ({ cookies }) => {
        const user = await getUser(cookies.get('session'));
        if (!user) return json({ message: 'Unauthorized' }, { status: 401 }); // short-circuit
        return { user };
    })
    .derive(({ context }) => ({ isAdmin: context.user.role === 'admin' }))
    .GET('/me', ({ context }) => ({ id: context.user.id, admin: context.isAdmin }));
```

- Return an object to add it to `context`.
- Return a `Response`, or throw `error()`/`redirect()`, to stop the request.
- Return nothing to continue unchanged.

Context flows into nested routers. To type it in a child router, create the child with the context it expects:

```ts
const admin = Router<{ user: User }>().GET('/stats', ({ context }) => stats(context.user));

const api = Router()
    .derive(async (event) => ({ user: await requireUser(event) }))
    .use('/admin', admin);
```

### Pre and post hooks

`pre` and `post` are the untyped, lower-level hooks:

```ts
const router = Router()
    .pre((event) => {
        // return a Response to short-circuit, a new event to replace it, or nothing
        if (maintenanceMode) return json({ message: 'Maintenance' }, { status: 503 });
    })
    .GET('/health', () => ({ ok: true }))
    .post((_event, response) => {
        const headers = new Headers(response.headers);
        headers.set('x-service-router', '1');
        return new Response(response.body, { status: response.status, headers });
    });
```

Use `derive` for auth, tenant and actor data that handlers read. Use `pre` for maintenance stops and tracing, and `post` for response metadata and shaping.

### `middleware`

Composes guard functions with a final service handler. Guard return objects are merged into `context` and the deprecated `guard` alias.

```ts
import { Action, middleware } from '@sourceregistry/sveltekit-service-manager';

const requireAuth = async ({ cookies }) => {
    const token = cookies.get('token');
    if (!token) throw Action.error(401, { message: 'Unauthorized' } as any);
    return { token };
};

export const route = middleware(
    async ({ context }) => Action.success(200, { token: context.token }),
    requireAuth,
);
```

Only real SvelteKit HTTP errors and redirects are treated as framework control flow. Other thrown values go through middleware error handlers or are rethrown.

### `callService`

Calls a service-local function, or returns a local value, without HTTP.

```ts
import { callService } from '@sourceregistry/sveltekit-service-manager';

const user = await callService('users', '42');
```

The call is typed through `App.Services`. `ServiceManager.Internal` and the deprecated `Service` value export are the same function.

---

## Client API

Import browser/client utilities from `@sourceregistry/sveltekit-service-manager/client`.

### `Service(name, config?)`

Creates a typed browser caller for public services.

```ts
import { Service } from '@sourceregistry/sveltekit-service-manager/client';

const ping = Service('ping');

const result = await ping.call('/health');
```

### Typed client

If a service's router is built by **chaining** (`Router().GET(...).POST(...)`) and the service is declared in `App.Services`, the client is typed end to end. `get`, `post`, `put`, `patch` and `delete` only accept that service's route patterns. Params, query and body are checked against the route and its schemas, and the result has the route's return type:

```ts
// src/lib/server/services/users.service.ts
const router = Router()
    .GET('/users/[id]', ({ params }) => json({ id: params.id, name: 'Ada' }))
    .POST('/users', { body: v.object({ name: v.string() }) }, ({ body }) => createUser(body));

const service = defineService({ name: 'users', route: router });
export type UsersService = typeof service;
export default registerService(service, import.meta);
```

```ts
// in a component or universal load
import { Service } from '@sourceregistry/sveltekit-service-manager/client';

const users = Service('users');

const user = await users.get('/users/[id]', { params: { id: '42' } });
//    ^? { id: string; name: string }

await users.post('/users', { body: { name: 'Grace' } });
// @ts-expect-error: body.name must be a string
await users.post('/users', { body: { name: 1 } });
```

- Paths are route patterns. `params` fill them in, URI-encoded. An optional `[[param]]` that is absent drops its segment.
- `query` takes an object; arrays become repeated keys.
- `init` passes extra `fetch` options such as `headers` or `signal`.
- Results are read like in `call()`: JSON parsed, action data decoded, text, or `undefined` for `204`. Non-2xx responses reject with `ServiceError`. A schema validation failure is a `400` whose `data` contains the issues.
- Routes nested with `.use(prefix, child)` appear under their prefix, and `.action()` routes appear as `post` routes.

Types only flow through chained calls. A router built with separate statements (`router.GET(...); router.POST(...);`) still works at runtime, but its client falls back to untyped methods (`any` results, any path).

Plain data and `json()` responses are JSON-serialized, so a `Date` arrives as a string. Use `Action.success()` when you need devalue types (`Date`, `Map`, `Set`, `BigInt`) to survive the trip.

#### Route building

```ts
ping.route('/health'); // /api/v1/services/ping/health
```

To include the current page search params, pass the current URL:

```ts
const ping = Service('ping', { url });

ping.route('/health', { includeSearchParams: true });
```

#### POST JSON

```ts
await ping.call('/echo', { message: 'hello' });
```

Passing a body defaults the method to `POST`. Plain objects and arrays are JSON-serialized with `content-type: application/json` (unless you set a content type yourself). `FormData`, `Blob`, `URLSearchParams`, `ArrayBuffer`, streams and strings are sent untouched:

```ts
const form = new FormData();
form.append('file', fileInput.files[0]);
await uploads.call('/avatar', form);
```

`call()` reads the response for you:

- JSON responses are parsed. For `Action.*` responses, the devalue-encoded `data` is decoded, so `Date`, `Map`, `Set`, `BigInt` and so on come back intact.
- Non-JSON responses resolve to text.
- Empty responses (for example `204`) resolve to `undefined`.

Use `raw()` to get the `Response` itself. It does not throw on non-2xx statuses.

#### Custom entrypoint or fetch

```ts
const ping = Service('ping', {
    entryPoint: '/api/v1/services',
    executor: fetch,
});
```

Entrypoints with `[param]` or `[...param]` placeholders are resolved from `config.params`.

The default entrypoint is `/api/v1/services`. To change it globally, declare `PUBLIC_SERVICE_ENTRYPOINT` in your app's `src/env.ts` (SvelteKit 3 only exposes declared variables):

```ts
import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
    PUBLIC_SERVICE_ENTRYPOINT: { public: true, schema: (value) => value }
});
```

### `ServiceError`

Failed calls reject with a `ServiceError` (an `Error` subclass). `data` holds the parsed error body. `ServiceError.Check(res)` resolves with `res` when it is OK and rejects with a `ServiceError` otherwise.

```ts
import { ServiceError } from '@sourceregistry/sveltekit-service-manager/client';

try {
    await ping.call('/private');
} catch (error) {
    if (error instanceof ServiceError) {
        console.error(error.code);
        console.error(error.data);
    }
}
```

---

## Response Helpers

```ts
import { Action, error, fail, file, json, text } from '@sourceregistry/sveltekit-service-manager';

Action.success(200, { ok: true });
Action.fail(400, { field: 'email' });
Action.error(401, { message: 'Unauthorized' } as any);
Action.redirect(302, '/login');

json({ ok: true });
text('hello');
file(blob, { mode: 'attachment', filename: 'report.csv' });
fail({ message: 'Bad request' }, { status: 400 });
error({ message: 'Internal error' }, { status: 500 });
```

Security-sensitive behavior:

- `json()` and `text()` set `Content-Length` from UTF-8 byte length.
- `file()` sanitizes the fallback `filename` value and emits `filename*` for encoded names.
- `Action.*` responses use JSON bodies with a `type` and `status` field.

---

## Vite Plugin

`@sourceregistry/sveltekit-service-manager/vite` exports `serviceManager(options?)`:

| Option | Default | |
| --- | --- | --- |
| `services` | `'src/lib/server/services/**/*.service.{ts,js}'` | Globs (relative to the Vite root) for service modules. Each module's default export must be `registerService(...)` or `ServiceManager.Load(...)`. |
| `types` | `'src/service-manager.d.ts'` | Where to write the generated `App.Services` declarations, or `false` to skip them. |
| `openapi` | off | `true` or settings: default OpenAPI settings for gateways that serve a document (see [OpenAPI](#openapi)). |

It provides two things, three with `openapi`:

- **`virtual:service-manager`.** Importing it eagerly imports every matched service module, so services register at startup and new files are picked up automatically.
- **Generated types.** For each service, it reads the literal `name` (the first `name: '...'` after `defineService(`) and declares `App.Services[name]` as the exact type of the module's default export. The file is rewritten on `vite dev`/`build`/`vitest` start and whenever files change during dev. Services whose name isn't a string literal are skipped with a warning; declare those by hand.

- **OpenAPI.** With `openapi`, the virtual module calls `ServiceManager.Configure({ openapi }, { defaults: true })`, with `info` taken from `package.json` unless you set it. As defaults, they never override what `hooks.server.ts` sets, even when the module runs again during dev. Gateways read the settings per request, so they apply from the first one.

Commit the generated file, or run a dev server, build or test before `svelte-check`. `svelte-kit sync` does not run Vite plugins.

## OpenAPI

Service routers can be documented as an OpenAPI 3.1 document. Paths, methods and path params come from the routes. Query params and request bodies come from route schemas. Everything else comes from each route's `openapi` docs.

### Serve it

A gateway with `openapi` serves `openapi.json` next to the services it exposes. Gateways without it serve nothing, so you choose which documents are public. Shared settings come from the Vite plugin (or `ServiceManager.Configure`):

```ts
// vite.config.ts
serviceManager({
    openapi: {
        info: { title: 'My API' },                 // title and version default to package.json
        components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
        security: [{ bearer: [] }]
    }
})

// src/routes/api/v1/services/[service_name]/[...catch]/+server.ts
export const { fallback } = createGateway({ access: ['users'], openapi: true }).endpoint;
```

| Gateway | Route file | Document |
| --- | --- | --- |
| `createGateway({ access: ['users'], openapi: true })` | `api/v1/services/[service_name]/[...catch]` | `/api/v1/services/openapi.json`: the services on its access list |
| `ServiceManager.Base(() => Api, { accessKey, openapi: true })` + `access('api')` | `api/v1/[...catch]` | `/api/v1/openapi.json`: that service, at `/api/v1/...` |

- **Gateway settings.** `openapi: true` uses the shared settings. An object is merged over them, for example `{ path: 'spec.json' }`. `info` and each kind of `components` are merged key by key; other keys, such as `security` or `tags`, are replaced. `undefined` values are skipped.
- **Shared `services`.** They apply to gateways that select by route param (the default, or `ServiceSelector.params`). A gateway with another selector documents the service it selected, unless its own `openapi.services` says otherwise. Names that aren't registered yet are left out.
- **No Vite plugin.** Call `ServiceManager.Configure({ openapi: { info } })` in `hooks.server.ts`, or put all the settings on the gateway.
- **Converter functions.** Vite settings must be JSON. Add a function such as `toJSONSchema` with `ServiceManager.Configure`, which merges into what the plugin set.
- **Not behind authentication.** The document is answered before the service runs, so the service's pre-hooks don't apply to it. Only services the gateway exposes are listed, even when `services` names others.

For a document elsewhere, use `openAPIHandler` in a route file of your own, or `createOpenAPIDocument(options)` to get the object, for example to write it to disk at build time:

```ts
// src/routes/docs/openapi.json/+server.ts
import { openAPIHandler } from '@sourceregistry/sveltekit-service-manager/openapi';
import { toJsonSchema } from '@valibot/to-json-schema'; // only needed for libraries without Standard JSON Schema

export const GET = openAPIHandler({
    info: { title: 'My API', version: '1.0.0' },
    services: ['users', { service: 'api', path: '/api/v1' }], // names, definitions, or mounts at a path of their own
    entryPoint: '/api/v1/services',  // where named services are mounted; default
    toJSONSchema: (schema) => toJsonSchema(schema as any),
});
```

`components`, `security`, `tags` and `externalDocs` are copied into the document. Their `tags` keep their order and get descriptions; route tags are added after them.

### Document routes

Add `openapi` next to a route's schemas. It is only read by the generator and adds no validation, so it also works on routes that parse their input by hand:

```ts
Router()
    .GET('/health', { openapi: { summary: 'Health check', security: [] } }, () => json({ ok: true }))
    .POST('/zones', {
        openapi: {
            summary: 'Create a zone',
            tags: ['Zones'],
            body: { schema: { $ref: '#/components/schemas/ZoneInput' } },   // JSON Schema or a Standard Schema
            responses: {
                '201': { description: 'Created', schema: { $ref: '#/components/schemas/Zone' } },
                '403': 'The token may not create zones'
            }
        }
    }, async ({ request }) => { /* ... */ });
```

| Field | |
| --- | --- |
| `summary`, `description`, `deprecated`, `operationId` | As in OpenAPI. A custom `operationId` names the first path of an optional `[[param]]`; the other gets the params appended. |
| `tags` | Replaces the service's tag. |
| `security` | Replaces the document's `security`; `[]` marks the route public. |
| `body` | `{ schema, description?, required? = true, contentType? = 'application/json' }`, for routes without a `body` schema. With one, only `description` is used. |
| `responses` | By status code: a description, or `{ description, schema?, contentType? }`. Replaces the generic `200`. A validated route still gets its `400` unless you document one. |
| `hidden` | Leaves the route out. |

- **Schemas.** A Standard Schema's own [Standard JSON Schema](https://standardschema.dev) support is used when present (Zod 4.2+, ArkType). Otherwise `toJSONSchema` runs, and without a converter the schema is `{}`. Plain JSON Schema objects are used as is.
- **One handler, several methods.** `USE(path, { openapi }, handler, methods?)` documents the route under each method it registers. Without `methods` that is all seven, `HEAD` and `OPTIONS` included, so list the ones the document should show.
- **Skipped services.** Services whose `route` is not a `ServiceRouter` are left out.

## Node Adapters

### `WebProxyServer` (formerly `Proxy`)

Runs a Node-style request listener, such as an Express app, inside a Fetch/SvelteKit service route.

```ts
import express from 'express';
import { WebProxyServer } from '@sourceregistry/sveltekit-service-manager';

const app = express();
app.get('/hello', (_req, res) => res.json({ hello: 'world' }));

const proxy = new WebProxyServer(app);

export const service = {
    name: 'express-demo',
    route: (event) => proxy.handle(event),
};
```

### `WebHTTPServer` (formerly `Server`)

Runs a `Router` or request handler as a standalone HTTP/HTTPS server.

```ts
import { Router, WebHTTPServer } from '@sourceregistry/sveltekit-service-manager';

const router = Router().GET('/health', () => new Response('ok'));

new WebHTTPServer(
    {
        router,
        origin: 'https://api.example.com',
        allowedHosts: ['api.example.com'],
    },
    { type: 'http' },
).listen(3000);
```

Standalone server hardening:

- malformed `Host` headers are rejected;
- `allowedHosts` restricts accepted hostnames;
- `origin` pins `event.url` to a trusted origin;
- cookies default to `httpOnly: true`, `sameSite: 'lax'`, and `secure: true` outside localhost. Callers may override these options explicitly.

---

## Production Guidance

- Use explicit gateway allow-lists with stable `accessKey` values.
- Add auth with router `derive` (typed context), `pre` hooks or `middleware` guards.
- Use route methods deliberately and rely on built-in `405` and `Allow` responses.
- Keep service `load()` side-effect-light and release resources in `cleanup()`.
- Use `Service()` for internal in-process calls when HTTP is unnecessary.
- For standalone servers, configure `origin` and `allowedHosts`.
- Add tests for access control, method restrictions, auth failures, and nested routing.
- Keep dependency audit clean in CI.

---

## Type Reference

```ts
// Gateway and service management
createGateway(options?)                  // = ServiceManager.Base(options?)
defineService(service)
registerService(service, importMeta?)    // = ServiceManager.Load
callService(name, ...args)               // = ServiceManager.Internal
ServiceManager.Reload(name)
ServiceManager.Reset()
ServiceManager.Registered
ServiceManager.Configure(config, opts?)  // app-wide settings, e.g. { openapi }; { defaults: true } fills only what isn't set
GatewayOptions
ServiceSelectorFn

// Router
Router<Context>()
ServiceRouter<Routes, Context>
router.derive(fn)
router.request(input, init?)
RouteSchemas                             // params, query, body, openapi
RouteDocs
StandardSchemaV1
TypedResponse<T>
RouteOutput<Out>
registerParamMatchers(matchers)
ParamMatcher
RouteHandler<Path>
PreRouteHandler
PostRouteHandler
RequestMethods

// Service contracts
Service<T, Args, Local>
ServiceHandler<Params, RouteId>
ServiceRequestEvent<Params, RouteId>
ServiceEndpoint
ServiceEndpointHandlers

// Client
Service(name, config?)          // .get/.post/.put/.patch/.delete typed from App.Services
ServiceError
PublicServices
ServiceRoutes<Name>
ServiceRequestOptions<Route>
fillServicePath(pattern, params)
toServiceSearch(query)

// Vite plugin (@sourceregistry/sveltekit-service-manager/vite)
serviceManager(options?)
'virtual:service-manager'

// OpenAPI (@sourceregistry/sveltekit-service-manager/openapi)
createOpenAPIDocument(options)
openAPIHandler(options)
GatewayOpenAPIOptions

// Node adapters
WebProxyServer
WebHTTPServer
createRequestEvent(request, options?)
```

---

## Exports

### Server

- `createGateway`, `defineService`, `registerService`, `callService`
- `ServiceManager`
- `ServiceRouter` / `Router`
- `Action`
- `middleware`
- `WebHTTPServer`, `WebProxyServer`, `createRequestEvent`
- `json`, `text`, `html`, `file`, `fail`, `error`

Deprecated aliases, to be removed in the next major: `Service` (use `callService`), `Server` (use `WebHTTPServer`), `Proxy` (use `WebProxyServer`).

### Client

- `Service`
- `ServiceError`
- `PublicServices`

---

## Testing Your Services

`router.request(input, init?)` runs a request through a router without SvelteKit. `input` can be a path, a `URL` or a `Request`:

```ts
import { describe, it, expect, afterEach } from 'vitest';
import { ServiceManager } from '@sourceregistry/sveltekit-service-manager';
import { router } from '$lib/server/services/users.service';

afterEach(() => ServiceManager.Reset());

it('returns the current user', async () => {
    const res = await router.request('/me', {
        headers: { cookie: 'session=abc' },
        locals: { user: { id: '1' } },
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: { id: '1' } });
});
```

- Thrown `error()` and `redirect()` become responses, like they do in SvelteKit endpoints.
- `event.setHeaders()` and `event.cookies.set()` end up on the returned response.
- `locals` and `platform` accept a value or a factory function.

`ServiceManager.Reset()` unregisters every service and runs each `cleanup()`, so tests don't share state through the singleton. `ServiceManager.Registered` lists the registered service names.

To test plain handlers, `createRequestEvent(request, options?)` builds a standalone SvelteKit-like `RequestEvent`.

---

## Development

```sh
npm test
npm run check
```

---

## License

[Apache-2.0](./LICENSE) (c) [A.P.A. Slaa](https://github.com/SourceRegistry)
