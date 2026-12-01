import {
    error,
    type Action as SVAction,
    type RequestEvent,
    type RequestHandler,
    isActionFailure,
    isHttpError,
    isRedirect
} from '@sveltejs/kit';

import {stringify} from 'devalue';
import {WebHTTPServer} from './helpers/WebHTTPServer.js';
import {WebProxyServer} from './helpers/WebProxyServer.js';
import {middleware as mWare} from './helpers/middleware.js';
import {controlFlowToResponse, createRequestEvent, type CreateRequestEventOptions} from './helpers/event.js';
import {
    readRequestBody,
    SchemaValidationError,
    searchParamsToObject,
    validateSchema,
    type RouteSchemas,
    type SchemaInput,
    type StandardSchemaV1
} from './helpers/schema.js';
import {json, type TypedResponse} from './helpers/utils.js';
import type {GatewayOpenAPIOptions, OpenAPIOptions, OpenAPIServiceMount} from '../openapi/index.js';

type MaybePromise<T> = T | Promise<T>;

type ViteImportMeta = ImportMeta & {
    hot?: {
        data: any;
        accept(cb?: (mod: any) => void): void;
        dispose(cb: (data: any) => void): void;
        prune?(cb: (data: any) => void): void;
    };
};

/**
 * Supported HTTP methods for routing and endpoint exposure.
 */
export type RequestMethods = 'GET' | 'PUT' | 'POST' | 'DELETE' | 'HEAD' | 'PATCH' | 'OPTIONS';

/**
 * Strict path parameter extractor for route strings (SvelteKit syntax):
 * - `[param]`          => `string`
 * - `[param=matcher]`  => `string` (only matches when the matcher accepts it)
 * - `[...param]`       => `string` (catch-all returned as a single string; user may split)
 * - `[[param]]`        => `string | undefined` (optional)
 */
export type ExtractPathParams<T extends string> = T extends `/${infer Segment}/${infer Rest}`
    ? MergeParams<ExtractSegmentParam<Segment>, ExtractPathParams<`/${Rest}`>>
    : T extends `/${infer Segment}`
        ? ExtractSegmentParam<Segment>
        : {};

export type ExtractSegmentParam<S extends string> = S extends `[[${infer Param}]]`
    ? { [K in StripParamMatcher<Param>]?: string }
    : S extends `[...${infer Param}]`
        ? { [K in StripParamMatcher<Param>]: string }
        : S extends `[${infer Param}]`
            ? { [K in StripParamMatcher<Param>]: string }
            : {};

/** `id=integer` => `id` */
export type StripParamMatcher<P extends string> = P extends `${infer Name}=${string}` ? Name : P;

export type MergeParams<A, B> = A & B;

/** `S[K]` when present, `undefined` otherwise. */
type SchemaOf<S, K extends keyof RouteSchemas> = S extends { readonly [P in K]: infer V } ? V : undefined;

/**
 * Event passed to route handlers.
 *
 * - `params` are typed from the path (or from the `params` schema output)
 * - `query`/`body` exist when a schema validated them
 * - `context` holds values added by {@link ServiceRouter.derive}
 */
export type RouteEvent<
    Path extends string,
    S extends RouteSchemas = {},
    Ctx = {}
> = ServiceRequestEvent<
    SchemaOf<S, 'params'> extends StandardSchemaV1
        ? StandardSchemaV1.InferOutput<SchemaOf<S, 'params'>> & Record<string, string>
        : RequestEvent['params'] & ExtractPathParams<Path>,
    Path
> & {
    readonly context: Ctx;
} & (SchemaOf<S, 'query'> extends StandardSchemaV1
    ? { readonly query: StandardSchemaV1.InferOutput<SchemaOf<S, 'query'>> }
    : {}) & (SchemaOf<S, 'body'> extends StandardSchemaV1
    ? { readonly body: StandardSchemaV1.InferOutput<SchemaOf<S, 'body'>> }
    : {});

/**
 * A route handler receives an enhanced request event.
 *
 * It may return a `Response`, plain data (sent as JSON), or nothing (`204 No Content`).
 */
export type RouteHandler<
    Path extends string,
    S extends RouteSchemas = {},
    Out = Response,
    Ctx = {}
> = (event: RouteEvent<Path, S, Ctx>) => MaybePromise<Out>;

/**
 * What a route returns on success, as seen by the typed client:
 * `TypedResponse<T>` gives `T`, plain data is itself, a bare `Response` is `unknown`.
 */
export type RouteOutput<Out> = Out extends Response
    ? Out extends TypedResponse<infer T> ? T : unknown
    : Out extends undefined | void ? undefined : Out;

/**
 * Type information recorded per route, consumed by the typed client.
 */
export interface RouteInfo {
    readonly params: unknown;
    readonly query: unknown;
    readonly body: unknown;
    readonly output: unknown;
}

/**
 * Route map of a router, keyed by `"<METHOD> <path>"`.
 */
export type RouteDefs = { [route: string]: RouteInfo };

/** Route map entry for one registration (distributes over method unions). */
export type RouteEntry<M extends string, Path extends string, S, Out> = {
    [K in `${M} ${Path}`]: {
        readonly params: SchemaOf<S, 'params'> extends StandardSchemaV1
            ? StandardSchemaV1.InferInput<SchemaOf<S, 'params'>>
            : ExtractPathParams<Path>;
        readonly query: SchemaInput<SchemaOf<S, 'query'>>;
        readonly body: SchemaInput<SchemaOf<S, 'body'>>;
        readonly output: RouteOutput<Out>;
    }
};

type NormalizePrefix<P extends string> = P extends `/${string}`
    ? (P extends `${infer Head}/` ? (Head extends '' ? '' : Head) : P)
    : NormalizePrefix<`/${P}`>;

type JoinPath<Prefix extends string, P extends string> = P extends '/'
    ? (NormalizePrefix<Prefix> extends '' ? '/' : NormalizePrefix<Prefix>)
    : `${NormalizePrefix<Prefix>}${P}`;

/** Re-key a child router's routes under a mount prefix (see {@link ServiceRouter.use}). */
export type PrefixRoutes<Prefix extends string, R> = {
    [K in keyof R as K extends `${infer M} ${infer P}` ? `${M} ${JoinPath<Prefix, P>}` : never]:
    R[K] extends RouteInfo
        ? Omit<R[K], 'params'> & { readonly params: R[K]['params'] & ExtractPathParams<NormalizePrefix<Prefix>> }
        : never
};

/**
 * Overloaded route registration for one HTTP method:
 * - `(path, handler)`
 * - `(path, schemas, handler)`, validating `params`/`query`/`body` with Standard Schemas first
 *   (invalid requests get a `400` JSON response with the issues)
 */
export interface RouteRegistrar<M extends RequestMethods, Routes extends RouteDefs, Ctx> {
    <Path extends string, Out = Response>(
        path: Path,
        handler: RouteHandler<Path, {}, Out, Ctx>
    ): ServiceRouter<Routes & RouteEntry<M, Path, {}, Out>, Ctx>;

    <Path extends string, const S extends RouteSchemas, Out = Response>(
        path: Path,
        schemas: S,
        handler: RouteHandler<Path, S, Out, Ctx>
    ): ServiceRouter<Routes & RouteEntry<M, Path, S, Out>, Ctx>;
}

/**
 * Context keys added by a {@link ServiceRouter.derive} function returning `Result`
 * (Responses and empty returns add nothing).
 */
export type DerivedContext<Result> = [Exclude<Result, Response | void | undefined | null>] extends [never]
    ? {}
    : Exclude<Result, Response | void | undefined | null>;

/**
 * Result contract for `ServiceRouter.pre()` handlers.
 *
 * - `void`: continue with current event
 * - `ServiceRequestEvent`: continue with replaced event
 * - `Response`: short-circuit routing and skip local/nested dispatch
 */
export type PreRouteHandlerResult =
    | void
    | ServiceRequestEvent
    | Response;

/**
 * Runs before request dispatch in {@link ServiceRouter.handle}.
 */
export type PreRouteHandler = (
    event: ServiceRequestEvent
) => MaybePromise<PreRouteHandlerResult>;

/**
 * Runs after request dispatch in {@link ServiceRouter.handle}.
 *
 * Return a `Response` to replace the outgoing response.
 */
export type PostRouteHandler = (
    event: ServiceRequestEvent,
    response: Response
) => MaybePromise<Response | void>;

// @ts-ignore
export type ActionHandler<
    Path extends string,
    OutputData extends Record<string, any> = Record<string, any>
    // @ts-ignore
> = SVAction<ExtractPathParams<Path>, OutputData, Path>;

/**
 * Internal route definition used by {@link ServiceRouter}.
 */
export interface Route<Path extends string> {
    readonly path: Path;
    readonly isAction: boolean;
    readonly regex: RegExp;
    readonly paramNames: ReadonlyArray<string>;
    readonly params: ReadonlyArray<CompiledParam>;
    readonly handler: RouteHandler<Path, any, any, any>;
    /** Schemas the route validates with (used for docs such as OpenAPI). */
    readonly schemas?: RouteSchemas;
    readonly method: RequestMethods;
    readonly isCatchAll: boolean;
    readonly isOptional: boolean;
    readonly priority: number; // higher = more specific
}

/**
 * Nested router definition used by {@link ServiceRouter.use}.
 */
interface NestedRouter {
    readonly prefix: string;
    readonly router: ServiceRouter<any, any>;
    readonly regex: RegExp;
    readonly paramNames: ReadonlyArray<string>;
    readonly params: ReadonlyArray<CompiledParam>;
    readonly isCatchAll: boolean;
    readonly isOptional: boolean;
    readonly priority: number;
}

/**
 * A service handler (either a function router or per-method map) receives a {@link ServiceRequestEvent}.
 */
export type ServiceHandler<
    Params extends Record<string, string> = Record<string, string>,
    RouteId extends string | null = string | null
> = (event: ServiceRequestEvent<Params, RouteId>) => MaybePromise<Response>;

/**
 * Enhanced RequestEvent passed into service handlers.
 *
 * Adds `route.base`, `route.service` and a rewritten `url` that points at the service-relative path.
 */
export interface ServiceRequestEvent<
    Params extends Record<string, string | string[] | undefined> = Record<string, string>,
    RouteId extends string | null = string | null
    // @ts-ignore
> extends Omit<RequestEvent<any, RouteId>, 'params'> {
    readonly params: Params;
    readonly route: {
        readonly id: RouteId;
        readonly base: string;
        readonly service: string;
        readonly serviceURL: URL;
        readonly baseURL: URL;
        readonly originalURL: URL;
    };
}

/**
 * Object returned by {@link ServiceManager.Base}.
 */
export interface ServiceEndpoint {
    /**
     * Restrict gateway access to only these service names.
     *
     * Calling access() replaces the current allow-list.
     */
    access(...keys: (keyof App.Services)[]): void;

    /**
     * SvelteKit RequestHandlers mapped by HTTP method, plus `fallback` for all methods.
     */
    readonly endpoint: ServiceEndpointHandlers;
}

/**
 * Resolves which service a gateway request targets.
 */
export type ServiceSelectorFn = (event: RequestEvent) => MaybePromise<Service>;

/**
 * Options for {@link ServiceManager.Base} / {@link createGateway}.
 */
export interface GatewayOptions {
    /**
     * Select the service from the request. Defaults to the `[service_name]` route param.
     * See {@link ServiceManager.ServiceSelector}.
     */
    selector?: ServiceSelectorFn;
    /**
     * Stable key for this gateway's allow-list, so it survives HMR re-evaluation of the route module.
     * Gateways sharing a key share an allow-list.
     */
    accessKey?: string;
    /**
     * Services reachable through this gateway. Equivalent to calling `access(...)` afterwards.
     */
    access?: ReadonlyArray<keyof App.Services>;
    /**
     * Serve an OpenAPI document of the exposed services from this gateway, at `openapi.json`
     * next to them (see {@link GatewayOpenAPIOptions}). Off by default. It is answered before any
     * service runs, so the service's own pre-hooks (such as authentication) don't apply to it.
     *
     * `true` uses the app-wide settings of {@link ServiceManager.Configure} (or the Vite plugin's
     * `openapi` option); an object is merged over them (`info` and each kind of `components`
     * key by key).
     */
    openapi?: boolean | GatewayOpenAPIOptions;
}

/**
 * App-wide settings, see {@link ServiceManager.Configure}.
 */
export interface ServiceManagerConfig {
    /**
     * Default settings for gateways that serve an OpenAPI document. This doesn't turn the
     * document on: each gateway opts in with its own `openapi` option (see
     * {@link GatewayOptions.openapi}). The Vite plugin's `openapi` option sets this from
     * `virtual:service-manager`. `false` clears them.
     */
    openapi?: GatewayOpenAPIOptions | false;
}

/** `value` without its `undefined` properties, so spreading it doesn't erase what it's merged over. */
const definedProps = <T extends object>(value: T): Partial<T> =>
    Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;

/**
 * `over` merged over `base`: top-level keys are replaced, except `info` and each kind of
 * `components` (`schemas`, `securitySchemes`, ...), which are merged key by key. `undefined`
 * values in `over` are skipped.
 */
const mergeOpenAPIOptions = (
    base: GatewayOpenAPIOptions | undefined,
    over: GatewayOpenAPIOptions
): GatewayOpenAPIOptions => {
    const merged: GatewayOpenAPIOptions = {...base, ...definedProps(over)};
    if (base?.info && over.info) merged.info = {...base.info, ...definedProps(over.info)};
    if (base?.components && over.components) {
        const components: Record<string, Record<string, unknown>> = {...base.components};
        for (const [kind, entries] of Object.entries(over.components)) {
            if (entries) components[kind] = {...base.components[kind], ...definedProps(entries)};
        }
        merged.components = components;
    }
    return merged;
};

/** `over` merged over `base` (see {@link ServiceManager.Configure}). */
const mergeConfig = (base: ServiceManagerConfig, over: ServiceManagerConfig): ServiceManagerConfig => ({
    ...base,
    ...definedProps(over),
    openapi: over.openapi === undefined ? base.openapi
        : over.openapi && base.openapi ? mergeOpenAPIOptions(base.openapi, over.openapi)
        : over.openapi
});

/** Selectors made by `ServiceManager.ServiceSelector.params`, with the param they read. */
const paramSelectors = new WeakMap<ServiceSelectorFn, string>();

type OpenAPIServiceEntry = OpenAPIOptions['services'][number];

const isOpenAPIMount = (entry: OpenAPIServiceEntry): entry is OpenAPIServiceMount =>
    typeof entry === 'object' && 'path' in entry && 'service' in entry;

/** The service an OpenAPI `services` entry refers to: a registered name or a definition. */
const openAPIServiceRef = (entry: OpenAPIServiceEntry) => isOpenAPIMount(entry) ? entry.service : entry;

/**
 * Service definition used by {@link ServiceManager.Load}.
 */
export interface Service<
    T extends string = string,
    Args extends readonly unknown[] = readonly unknown[],
    L = unknown
> {
    /**
     * Name of the service make also api route service_name
     */
    readonly name: T;
    readonly local?: ((...args: Args) => L) | L;
    readonly route?: Partial<Record<RequestMethods, ServiceHandler>> | ServiceRouter<any, any> | ServiceHandler;
    /**
     * @important Make sure this is side effect free.
     */
    readonly load?: () => MaybePromise<void>;
    readonly cleanup?: () => MaybePromise<void>;
    readonly dependsOn?: ReadonlyArray<keyof App.Services>;
    /**
     * Allows hot module reload linking
     */
    readonly hmr?: ViteImportMeta
}

/**
 * Internal service error used to translate failures to HTTP errors.
 */
class ServiceError extends Error {
    constructor(
        public readonly status: number,
        message: string,
        public readonly data?: unknown
    ) {
        super(message);
        this.name = 'ServiceError';
    }
}

/**
 * Helper type to produce readable compile-time errors for Service.Local access.
 */
type ErrorMessage<T extends string> = {
    readonly error: T;
    readonly __brand: never;
};

export type ServiceLocalParameters<T extends keyof App.Services> = App.Services[T] extends {
        local: (...args: infer Args) => any;
    }
    ? Args
    : readonly [];

export type ServiceLocalReturn<T extends keyof App.Services> = App.Services[T] extends {
        local: (...args: any[]) => infer R;
    }
    ? R
    : App.Services[T] extends { local: infer L }
        ? L
        : ErrorMessage<`Service '${T}' does not have a local function defined`>;

/**
 * SvelteKit request handlers for every supported method, plus `fallback`.
 *
 * Export `fallback` to route every HTTP method through the handler:
 * ```ts
 * export const { fallback } = endpoint;
 * ```
 */
export type ServiceEndpointHandlers = Record<RequestMethods, RequestHandler> & {
    readonly fallback: RequestHandler;
};

const createEndpointHandlers = (handle: RequestHandler): ServiceEndpointHandlers => ({
    GET: handle,
    PUT: handle,
    POST: handle,
    DELETE: handle,
    HEAD: handle,
    PATCH: handle,
    OPTIONS: handle,
    fallback: handle
});

/**
 * A param matcher, as in SvelteKit's `src/params/*.ts` (`export const match = ...`).
 */
export type ParamMatcher = (param: string) => boolean;

/**
 * Matchers registered through {@link registerParamMatchers}. Process-wide, like SvelteKit's `src/params`.
 */
const paramMatchers = new Map<string, ParamMatcher>();

/**
 * Register param matchers for `[param=matcher]` route segments.
 *
 * Accepts a plain map, or the result of an eager `import.meta.glob` over SvelteKit's params directory,
 * so service routes can share the app's matchers:
 *
 * ```ts
 * registerParamMatchers({ integer: (param) => /^\d+$/.test(param) });
 * registerParamMatchers(import.meta.glob('/src/params/*.{ts,js}', { eager: true }));
 * ```
 *
 * For glob results, the matcher name is the file name without extension.
 */
export const registerParamMatchers = (
    matchers: Record<string, ParamMatcher | { match: ParamMatcher }>
): void => {
    for (const [key, value] of Object.entries(matchers)) {
        const name = key.split('/').pop()!.replace(/\.[^.]+$/, '');
        const fn = typeof value === 'function' ? value : value?.match;
        if (typeof fn !== 'function') throw new Error(`Param matcher "${name}" must be a function or export \`match\``);
        paramMatchers.set(name, fn);
    }
};

/**
 * One dynamic segment of a compiled route pattern.
 */
export interface CompiledParam {
    readonly name: string;
    readonly matcher?: string;
    readonly optional: boolean;
    readonly rest: boolean;
}

interface CompiledPattern {
    readonly regex: RegExp;
    readonly params: ReadonlyArray<CompiledParam>;
    readonly paramNames: ReadonlyArray<string>;
    readonly isCatchAll: boolean;
    readonly isOptional: boolean;
    readonly priority: number;
}

/**
 * Cache for compiled patterns to avoid repeated parsing.
 */
const patternCache = new Map<string, CompiledPattern>();

const escapeRegex = (value: string) => value.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');

/**
 * Compile a SvelteKit-style path (e.g. `/users/[id=integer]/[[tab]]`) into a regex + param metadata.
 *
 * - `route` patterns are end-anchored; catch-alls span multiple segments.
 * - `prefix` patterns (nested routers) match the start of a path; catch-alls match one segment.
 */
const compilePattern = (path: string, kind: 'route' | 'prefix'): CompiledPattern => {
    const cacheKey = `${kind}:${path}`;
    const cached = patternCache.get(cacheKey);
    if (cached) return cached;

    const params: CompiledParam[] = [];
    let regexString = '';
    let priority = 0;

    for (const part of path.split('/').filter(Boolean)) {
        let inner: string;
        let optional = false;
        let rest = false;

        if (part.startsWith('[[') && part.endsWith(']]')) {
            inner = part.slice(2, -2);
            optional = true;
        } else if (part.startsWith('[...') && part.endsWith(']')) {
            inner = part.slice(4, -1);
            rest = true;
        } else if (part.startsWith('[') && part.endsWith(']')) {
            inner = part.slice(1, -1);
        } else {
            regexString += '/' + escapeRegex(part);
            priority += 1;
            continue;
        }

        const [name, matcher] = inner.split('=');
        params.push({name, matcher: matcher || undefined, optional, rest});

        if (optional) {
            regexString += '(?:/([^/]*))?';
            priority -= 5;
        } else if (rest) {
            regexString += kind === 'route' ? '/(.+)' : '/([^/]+)';
            priority -= 10;
        } else {
            regexString += '/([^/]+)';
            // A matcher makes a dynamic segment more specific than a plain one.
            priority -= matcher ? 0.5 : 1;
        }
    }

    const compiled: CompiledPattern = {
        regex: new RegExp(kind === 'route' ? `^${regexString}/?$` : `^${regexString}(?=/|$)`),
        params,
        paramNames: params.map((p) => p.name),
        isCatchAll: params.some((p) => p.rest),
        isOptional: params.some((p) => p.optional),
        priority
    };

    patternCache.set(cacheKey, compiled);
    return compiled;
};

/** `decodeURIComponent` that leaves malformed sequences as-is. */
const safeDecode = (value: string | undefined): string | undefined => {
    if (value === undefined || !value.includes('%')) return value;
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
};

/**
 * Match a path against a compiled pattern, applying param matchers.
 *
 * Param values are URI-decoded and absent optional params are `undefined`, like in SvelteKit.
 */
const matchPattern = (
    pattern: Pick<CompiledPattern, 'regex' | 'params'>,
    path: string
): { params: Record<string, string | undefined>; matched: string } | null => {
    const match = path.match(pattern.regex);
    if (!match) return null;

    const params: Record<string, string | undefined> = {};
    for (let i = 0; i < pattern.params.length; i++) {
        const param = pattern.params[i];
        const value = safeDecode(match[i + 1]);

        if (value === undefined || (param.optional && value === '')) {
            params[param.name] = param.optional ? undefined : '';
            continue;
        }

        if (param.matcher) {
            const matcher = paramMatchers.get(param.matcher);
            if (!matcher) {
                throw new Error(`Unknown param matcher "${param.matcher}". Register it with registerParamMatchers().`);
            }
            if (!matcher(value)) return null;
        }

        params[param.name] = value;
    }

    return {params, matched: match[0]};
};

/**
 * Normalize a handler return value: Responses pass through, `undefined` becomes `204`,
 * anything else is sent as JSON.
 */
const toResponse = (value: unknown): Response => {
    if (value instanceof Response) return value;
    if (value === undefined) return new Response(null, {status: 204});
    return json(value);
};

/**
 * Wrap a handler so params/query/body are validated (and replaced by the schema outputs) first.
 */
const withSchemas = (schemas: RouteSchemas, handler: RouteHandler<any, any, any, any>): RouteHandler<any, any, any, any> =>
    async (event) => {
        let validated: Record<string, unknown>;
        try {
            validated = {};
            if (schemas.params) validated.params = await validateSchema('params', schemas.params, event.params);
            if (schemas.query) validated.query = await validateSchema('query', schemas.query, searchParamsToObject(event.url.searchParams));
            if (schemas.body) validated.body = await validateSchema('body', schemas.body, await readRequestBody(event.request));
        } catch (err) {
            if (err instanceof SchemaValidationError) return err.toResponse();
            throw err;
        }
        return handler({...event, ...validated} as any);
    };

/**
 * A minimal, fast router for service-relative routing.
 *
 * Optimizations:
 * - Routes are indexed per method (avoids scanning non-matching methods)
 * - Routes and nested routers are sorted once on mutation (not per request)
 * - Param extraction uses stored match + metadata (no extra regex compile per match)
 */
export class ServiceRouter<Routes extends RouteDefs = {}, Ctx = {}> {
    /**
     * Type-only carrier of this router's route map and context (never set at runtime).
     * Read by the typed client through `App.Services`.
     */
    declare readonly '~types'?: { readonly routes: Routes; readonly context: Ctx };

    private _routes: Route<any>[] = [];
    private _nestedRouters: NestedRouter[] = [];
    private preHandlers: PreRouteHandler[] = [];
    private postHandlers: PostRouteHandler[] = [];

    private routesSorted = false;
    private nestedSorted = false;

    private routesByMethod: Record<RequestMethods, Route<any>[]> = {
        GET: [],
        PUT: [],
        POST: [],
        DELETE: [],
        HEAD: [],
        PATCH: [],
        OPTIONS: []
    };

    /**
     * @warning Dangerous read-only access. Do not mutate.
     * The router relies on these objects for matching requests.
     */
    get routes(): readonly Route<any>[] {
        return this._routes;
    }

    /**
     * @warning Dangerous read-only access. Do not mutate.
     * Nested routers are used for prefix dispatch.
     */
    get nestedRouters(): readonly NestedRouter[] {
        return this._nestedRouters;
    }

    /** Register a GET handler: `(path, handler)` or `(path, schemas, handler)`. */
    readonly GET: RouteRegistrar<'GET', Routes, Ctx> = (path: string, a: any, b?: any) => this.register('GET', path, a, b);

    /** Register a PUT handler: `(path, handler)` or `(path, schemas, handler)`. */
    readonly PUT: RouteRegistrar<'PUT', Routes, Ctx> = (path: string, a: any, b?: any) => this.register('PUT', path, a, b);

    /** Register a POST handler: `(path, handler)` or `(path, schemas, handler)`. */
    readonly POST: RouteRegistrar<'POST', Routes, Ctx> = (path: string, a: any, b?: any) => this.register('POST', path, a, b);

    /** Register a PATCH handler: `(path, handler)` or `(path, schemas, handler)`. */
    readonly PATCH: RouteRegistrar<'PATCH', Routes, Ctx> = (path: string, a: any, b?: any) => this.register('PATCH', path, a, b);

    /** Register a DELETE handler: `(path, handler)` or `(path, schemas, handler)`. */
    readonly DELETE: RouteRegistrar<'DELETE', Routes, Ctx> = (path: string, a: any, b?: any) => this.register('DELETE', path, a, b);

    /** Register a HEAD handler: `(path, handler)` or `(path, schemas, handler)`. */
    readonly HEAD: RouteRegistrar<'HEAD', Routes, Ctx> = (path: string, a: any, b?: any) => this.register('HEAD', path, a, b);

    /** Register an OPTIONS handler: `(path, handler)` or `(path, schemas, handler)`. */
    readonly OPTIONS: RouteRegistrar<'OPTIONS', Routes, Ctx> = (path: string, a: any, b?: any) => this.register('OPTIONS', path, a, b);

    /**
     * Register a pre-dispatch hook.
     *
     * Hooks run in registration order before nested/local route matching.
     * A hook may return:
     * - `void` to continue
     * - a new `ServiceRequestEvent` to replace the current event
     * - a `Response` to short-circuit the request
     */
    pre(handler: PreRouteHandler): this {
        this.preHandlers.push(handler);
        return this;
    }

    /**
     * Add typed values to `event.context` for every request handled by this router
     * (and routers nested in it). Runs as a pre-dispatch hook, in registration order.
     *
     * - Return an object to merge it into `event.context`.
     * - Return a `Response` (or throw `error()`/`redirect()`) to short-circuit.
     * - Return nothing to continue unchanged.
     *
     * Handlers registered after `derive()` see the added keys in their `context` type.
     *
     * ```ts
     * Router()
     *     .derive(async ({ cookies }) => {
     *         const user = await getUser(cookies.get('session'));
     *         if (!user) return json({ message: 'Unauthorized' }, { status: 401 });
     *         return { user };
     *     })
     *     .GET('/me', ({ context }) => context.user);
     * ```
     */
    derive<Result>(
        fn: (event: RouteEvent<string, {}, Ctx>) => MaybePromise<Result>
    ): ServiceRouter<Routes, Ctx & DerivedContext<Result>> {
        this.preHandlers.push(async (event) => {
            const context = (event as any).context ?? {};
            const result = await fn({...event, context} as any);
            if (result instanceof Response) return result;
            if (!result || typeof result !== 'object') return;
            return {...event, context: {...context, ...result}} as ServiceRequestEvent;
        });
        return this as any;
    }

    /**
     * Register a post-dispatch hook.
     *
     * Hooks run in registration order after a response is produced.
     * Returning a `Response` replaces the current outgoing response.
     */
    post(handler: PostRouteHandler): this {
        this.postHandlers.push(handler);
        return this;
    }

    /**
     * Remove routes or nested routers.
     *
     * - If `method` is omitted: removes the nested router with this prefix AND all routes with this exact path.
     * - If `method` is provided: removes only the route with this exact path+method.
     */
    discard(path_or_prefix: string, method?: RequestMethods): this {
        if (!method) {
            this._nestedRouters = this._nestedRouters.filter(({prefix}) => path_or_prefix !== prefix);
            this.nestedSorted = false;
        }

        // Correct removal logic: remove only items matching the selector (path + optional method)
        const beforeLen = this._routes.length;
        this._routes = this._routes.filter(
            (r) => !(r.path === path_or_prefix && (!method || r.method === method))
        );

        if (this._routes.length !== beforeLen) {
            this.rebuildMethodIndex();
            this.routesSorted = false;
        }

        return this;
    }

    /**
     * Mount a nested router under a prefix.
     *
     * Prefix supports dynamic segments (e.g. `/users/[id]`).
     */
    use<Prefix extends string, Child extends RouteDefs = {}>(
        prefix: Prefix,
        router: ServiceRouter<Child, any>
    ): ServiceRouter<Routes & PrefixRoutes<Prefix, Child>, Ctx> {
        const normalizedPrefix = this.normalizePrefix(prefix);
        const prefixRegex = compilePattern(normalizedPrefix, 'prefix');

        this._nestedRouters.push({
            prefix: normalizedPrefix,
            router,
            regex: prefixRegex.regex,
            paramNames: prefixRegex.paramNames,
            params: prefixRegex.params,
            isCatchAll: prefixRegex.isCatchAll,
            isOptional: prefixRegex.isOptional,
            priority: prefixRegex.priority
        });

        this.nestedSorted = false;
        return this as any;
    }

    /**
     * Register a SvelteKit `Action`-style handler under POST, returning an Action JSON Response.
     */
    action<Path extends string, OutputData extends Record<string, any> | void = Record<string, any>>(
        path: Path,
        handler: ActionHandler<Path, OutputData & Record<string, any>>
    ): ServiceRouter<Routes & {
        [K in `POST ${Path}`]: {
            readonly params: ExtractPathParams<Path>;
            readonly query: undefined;
            readonly body: FormData | Record<string, unknown>;
            readonly output: { type: 'success'; status: number; data: Exclude<OutputData, void> };
        }
    }, Ctx> {
        return this.addHandler(
            'POST',
            path,
            async (event) => {
                try {
                    // Params and route id were already resolved by local route dispatch.
                    const result = await handler(event as any);
                    return this.formatActionResult(result);
                } catch (err) {
                    return this.handleActionError(err);
                }
            },
            true
        ) as any;
    }

    /**
     * Register one handler for several HTTP methods (all of them by default):
     * `(path, handler, methods?)` or `(path, schemas, handler, methods?)`.
     * The schemas (and `openapi` docs) apply to every method.
     */
    USE<Path extends string, Out = Response, M extends RequestMethods = RequestMethods>(
        path: Path,
        handler: RouteHandler<Path, {}, Out, Ctx>,
        methods?: M[]
    ): ServiceRouter<Routes & RouteEntry<M, Path, {}, Out>, Ctx>;
    USE<Path extends string, const S extends RouteSchemas, Out = Response, M extends RequestMethods = RequestMethods>(
        path: Path,
        schemas: S,
        handler: RouteHandler<Path, S, Out, Ctx>,
        methods?: M[]
    ): ServiceRouter<Routes & RouteEntry<M, Path, S, Out>, Ctx>;
    USE(path: string, a: any, b?: any, c?: any): any {
        const [schemas, handler, methods] = typeof a === 'function' ? [undefined, a, b] : [a as RouteSchemas, b, c];
        const wrapped = schemas && (schemas.params || schemas.query || schemas.body) ? withSchemas(schemas, handler) : handler;
        const all: RequestMethods[] = ['GET', 'PUT', 'POST', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'];
        for (const method of (methods as RequestMethods[] | undefined) ?? all) this.addHandler(method, path, wrapped, false, schemas);
        return this;
    }

    /**
     * Handle a service-relative request by matching nested routers first, then local routes.
     *
     * A `Response` thrown by a pre-hook or a route handler is answered like a returned one
     * (and still passes the post-hooks), as `middleware()` already does. Anything else that
     * is thrown propagates.
     */
    public async handle(event: ServiceRequestEvent): Promise<Response> {
        let currentEvent: ServiceRequestEvent = event;
        let response: Response | null = null;

        try {
            for (const hook of this.preHandlers) {
                const result = await hook(currentEvent);
                if (!result) continue;

                if (result instanceof Response) {
                    response = result;
                    break;
                }

                currentEvent = result;
            }

            if (!response) {
                const {url, request} = currentEvent;
                const method = request.method as RequestMethods;

                // Use the already processed service path from createServiceRequest
                const path = this.normalizePath(currentEvent.route.service || url.pathname);

                // Check nested routers first
                const nestedResponse = this.handleNestedRouters(currentEvent, path);
                if (nestedResponse) {
                    response = await nestedResponse;
                } else {
                    // Sort route lists once if needed
                    if (!this.routesSorted) this.sortRoutes();
                    response = await this.handleLocalRoutes(currentEvent, method, path);
                }
            }
        } catch (err) {
            if (!(err instanceof Response)) throw err;
            response = err;
        }

        for (const hook of this.postHandlers) {
            const next = await hook(currentEvent, response);
            if (next instanceof Response) response = next;
        }

        return response;
    }

    /**
     * Remove all registered routes and nested routers.
     * Useful for HMR to prevent stale route handlers from remaining registered.
     */
    public reset(): this {
        this._routes = [];
        this._nestedRouters = [];
        this.preHandlers = [];
        this.postHandlers = [];

        // Clear indexes
        this.routesByMethod = {
            GET: [],
            PUT: [],
            POST: [],
            DELETE: [],
            HEAD: [],
            PATCH: [],
            OPTIONS: []
        };

        // No routes/routers exist, so "sorted" is trivially true
        this.routesSorted = true;
        this.nestedSorted = true;

        return this;
    }

    /**
     * Dispatch a request through this router without SvelteKit — handy for unit tests.
     *
     * - `input` may be a path (`'/users/42'`), a URL or a `Request`.
     * - Thrown `error()`/`redirect()` become Responses (JSON body / `Location` header), like SvelteKit endpoints.
     * - Headers from `event.setHeaders()` and cookies from `event.cookies.set()` are applied to the response.
     *
     * ```ts
     * const res = await router.request('/users/42', { locals: { user } });
     * expect(res.status).toBe(200);
     * ```
     */
    public async request(
        input: string | URL | Request,
        init: RequestInit & Omit<CreateRequestEventOptions, 'onSetHeader' | 'onSetCookie'> & {
            /** Origin used to resolve path inputs. Defaults to `http://localhost`. */
            origin?: string;
        } = {}
    ): Promise<Response> {
        const {locals, platform, params, fetch: fetchImpl, getClientAddress, origin = 'http://localhost', ...requestInit} = init;
        const request = input instanceof Request
            ? new Request(input, requestInit)
            : new Request(new URL(String(input), origin), requestInit);

        const created = createRequestEvent(request, {locals, platform, params, fetch: fetchImpl, getClientAddress});
        const {event} = created;

        let response: Response;
        try {
            response = await this.handle(Object.defineProperty({
                ...event,
                route: {
                    id: null,
                    base: '',
                    service: event.url.pathname,
                    serviceURL: event.url,
                    baseURL: new URL('/', event.url),
                    originalURL: new URL(event.url)
                }
            }, 'locals', {get: () => event.locals, enumerable: true}) as unknown as ServiceRequestEvent);
        } catch (err) {
            const controlFlow = controlFlowToResponse(err);
            if (!controlFlow) throw err;
            response = controlFlow;
        }

        return created.finalize(response);
    }

    /**
     * Shared implementation of the method registrars (`GET`, `POST`, ...).
     */
    private register(method: RequestMethods, path: string, schemasOrHandler: any, maybeHandler?: any): any {
        if (typeof schemasOrHandler === 'function') return this.addHandler(method, path, schemasOrHandler);
        const schemas = schemasOrHandler as RouteSchemas;
        // Docs alone (`{ openapi }`) need no validation wrapper.
        const validates = Boolean(schemas.params || schemas.query || schemas.body);
        return this.addHandler(method, path, validates ? withSchemas(schemas, maybeHandler) : maybeHandler, false, schemas);
    }

    /**
     * Add a new route handler to the router.
     */
    private addHandler<Path extends string>(
        method: RequestMethods,
        path: Path,
        handler: RouteHandler<Path, any, any, any>,
        isAction: boolean = false,
        schemas?: RouteSchemas
    ): this {
        const {regex, params, paramNames, isCatchAll, isOptional, priority} = compilePattern(path, 'route');

        const route: Route<Path> = {
            method,
            path,
            regex,
            params,
            paramNames,
            handler,
            schemas,
            isAction,
            isCatchAll,
            isOptional,
            priority
        };

        this._routes.push(route);
        this.routesByMethod[method].push(route);

        this.routesSorted = false;
        return this;
    }

    /**
     * Rebuild the per-method index from the master route list.
     * Used after discard operations.
     */
    private rebuildMethodIndex(): void {
        this.routesByMethod = {
            GET: [],
            PUT: [],
            POST: [],
            DELETE: [],
            HEAD: [],
            PATCH: [],
            OPTIONS: []
        };
        for (const r of this._routes) this.routesByMethod[r.method].push(r);
    }

    /**
     * Sort routes by descending priority (more specific first) per method.
     */
    private sortRoutes(): void {
        for (const m of Object.keys(this.routesByMethod) as RequestMethods[]) {
            this.routesByMethod[m].sort((a, b) => b.priority - a.priority);
        }
        this.routesSorted = true;
    }

    /**
     * Sort nested routers once by descending priority (more specific prefixes first).
     */
    private sortNested(): void {
        this._nestedRouters.sort((a, b) => b.priority - a.priority);
        this.nestedSorted = true;
    }

    /**
     * Normalize prefix input to a stable internal form.
     */
    private normalizePrefix(prefix: string): string {
        const normalized = prefix.startsWith('/') ? prefix : `/${prefix}`;
        return normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
    }

    /**
     * Normalize a request path (remove trailing slash, keep `/`).
     */
    private normalizePath(path: string): string {
        return path.replace(/\/$/, '') || '/';
    }

    /**
     * Attempt to dispatch the request to a nested router.
     */
    private handleNestedRouters(event: ServiceRequestEvent, path: string): MaybePromise<Response> | null {
        if (!this.nestedSorted) this.sortNested();

        for (const nestedRouter of this._nestedRouters) {
            const prefixMatch = matchPattern(nestedRouter, path);
            if (!prefixMatch) continue;

            const prefixParams = prefixMatch.params;
            const rest = path.slice(prefixMatch.matched.length);
            const remainingPath = rest ? (rest.startsWith('/') ? rest : `/${rest}`) : '/';

            const newUrl = new URL(event.url);
            newUrl.pathname = remainingPath;

            const nestedEvent: ServiceRequestEvent = {
                ...event,
                url: newUrl,
                params: {...event.params, ...prefixParams} as Record<string, string>,
                route: {
                    ...event.route,
                    base: `${event.route.base}${nestedRouter.prefix}`,
                    service: remainingPath
                }
            };

            return nestedRouter.router.handle(nestedEvent);
        }

        return null;
    }

    /**
     * Match and handle a local route for a given method.
     *
     * Routes are pre-indexed by method to avoid scanning irrelevant routes.
     */
    private handleLocalRoutes(
        event: ServiceRequestEvent,
        method: RequestMethods,
        path: string
    ): MaybePromise<Response> {
        const dispatch = (list: Route<any>[]): MaybePromise<Response> | null => {
            for (const route of list) {
                const match = matchPattern(route, path);
                if (!match) continue;

                const enhancedEvent = {
                    ...event,
                    context: (event as any).context ?? {},
                    params: {...event.params, ...match.params},
                    route: {...event.route, id: route.path}
                } as ServiceRequestEvent;

                const result = route.handler(enhancedEvent as any);
                return result instanceof Promise ? result.then(toResponse) : toResponse(result);
            }
            return null;
        };

        const response = dispatch(this.routesByMethod[method]);
        if (response) return response;

        // Like SvelteKit: answer HEAD with the GET handler, without a body.
        if (method === 'HEAD') {
            const getResponse = dispatch(this.routesByMethod.GET);
            if (getResponse) {
                return Promise.resolve(getResponse).then((res) => new Response(null, {
                    status: res.status,
                    statusText: res.statusText,
                    headers: res.headers
                }));
            }
        }

        const allowedMethods = this.getAllowedMethodsForPath(path);
        if (allowedMethods.length > 0) {
            const allowHeader = allowedMethods.join(', ');

            if (method === 'OPTIONS') {
                return new Response(null, {
                    status: 204,
                    headers: {
                        Allow: allowHeader
                    }
                });
            }

            return new Response(
                JSON.stringify({
                    message: `Method ${method} not allowed`,
                    allowed: allowedMethods
                }),
                {
                    status: 405,
                    headers: {
                        'Content-Type': 'application/json',
                        Allow: allowHeader
                    }
                }
            );
        }

        throw error(404, {message: `Route not found: ${method} ${path}`});
    }

    /**
     * Collect allowed methods for a path across all routes.
     *
     * If GET exists, HEAD is considered allowed.
     * OPTIONS is considered allowed whenever any route matches.
     */
    private getAllowedMethodsForPath(path: string): RequestMethods[] {
        const allowed = new Set<RequestMethods>();

        for (const route of this._routes) {
            if (matchPattern(route, path)) {
                allowed.add(route.method);
            }
        }

        if (allowed.has('GET')) allowed.add('HEAD');
        if (allowed.size > 0) allowed.add('OPTIONS');

        const order: RequestMethods[] = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
        return order.filter((m) => allowed.has(m));
    }

    /**
     * Convert a SvelteKit Action result to a JSON response.
     */
    private formatActionResult(result: any): Response {
        if (result instanceof Response) return result;
        // SvelteKit's `fail(status, data)`
        if (isActionFailure(result)) return Action.fail(result.status, (result.data ?? {}) as Record<string, any>);
        // Plain `{ type: 'failure', status, data }` objects
        if (result?.type === 'failure' && 'status' in result && result.status) {
            return Action.fail(result.status, result.data);
        }
        return Action.success(200, result ?? undefined);
    }

    /**
     * Normalize known SvelteKit error/redirect shapes into Action responses.
     */
    private handleActionError(err: unknown): Response {
        if (isHttpError(err)) {
            return Action.error(err.status, err.body);
        }
        if (isRedirect(err)) {
            return Action.redirect(err.status, err.location);
        }
        throw err;
    }

    /**
     * Convenience constructor for a new router instance.
     *
     * Pass `Ctx` to type `event.context` in a child router that is mounted (with `use()`)
     * under a parent whose `derive()` provides it: `Router<{ user: User }>()`.
     */
    static New<Ctx = {}>(): ServiceRouter<{}, Ctx> {
        return new ServiceRouter<{}, Ctx>();
    }


    static Local(): { router: ServiceRouter; endpoint: ServiceEndpointHandlers } {
        const router = new ServiceRouter();
        const handle: RequestHandler = async (event) => {
            try {

                const requestedFullPath = event.url.pathname.split('/').filter(Boolean);

                // Derive base/catch positions from route id segments (keeps compatibility with your current approach)
                const routeId =
                    event.route.id
                        ?.split('/')
                        .filter(Boolean)
                        .filter((e) => !(e.startsWith('(') && e.endsWith(')'))) ?? [];

                const catchAllIndex = routeId.findIndex((segment) => segment.startsWith('[...'));
                if (catchAllIndex === -1) {
                    throw new Error('Route must have a catch-all segment [...] at the end');
                }

                const basePathParts = requestedFullPath.slice(0, catchAllIndex);
                const basePath = '/' + (basePathParts.length > 0 ? basePathParts.join('/') : '');

                const servicePathParts = requestedFullPath.slice(catchAllIndex);
                const servicePath = servicePathParts.length > 0 ? '/' + servicePathParts.join('/') : '/';

                const serviceURL = new URL(event.url);
                serviceURL.pathname = servicePath;

                return await router.handle({
                    ...event,
                    url: serviceURL,
                    route: {
                        ...event.route,
                        service: servicePath,
                        base: basePath,
                        serviceURL,
                        baseURL: new URL(basePath, event.url),
                        originalURL: new URL(event.url)
                    }
                } as ServiceRequestEvent)
            } catch (err) {
                // A thrown Response is an answer, not a failure (SvelteKit would turn it into a 500).
                if (err instanceof Response) return err;
                if (err instanceof ServiceError) throw error(err.status, {message: err.message});
                throw err;
            }
        };

        return {
            router,
            endpoint: createEndpointHandlers(handle)
        }
    }

}

/**
 * Service registry and gateway utilities.
 *
 * - Use {@link ServiceManager.Load} to register services
 * - Use {@link ServiceManager.Base} to expose the gateway handlers in a SvelteKit route
 * - Use {@link ServiceManager.Internal} to call service-local functions from server code
 */
export class ServiceManager {
    private static readonly instance = new ServiceManager();
    private static anonAccessKeyCounter = 0;
    private config: ServiceManagerConfig = {};
    private readonly services = new Map<string, Service>();
    private readonly loadingPromises = new Map<string, Promise<void>>();

    private readonly accessLists = new Map<string, Set<string>>();

    /**
     * HMR-only: gates for services currently mid-reload (dispose has run / about to run,
     * replacement not yet registered). Lets gateway requests wait instead of 404/403'ing.
     */
    private readonly reloadGates = new Map<string, Promise<void>>();

    private getAccessList(key: string): Set<string> {
        let set = this.accessLists.get(key);
        if (!set) {
            set = new Set<string>();
            this.accessLists.set(key, set);
        }
        return set;
    }


    private constructor() {
    }

    /**
     * Load a service definition (supports `export default` and optional HMR).
     *
     * @param service The service object or module `{ default: service }`
     * @param module Pass `import.meta` from the service file for HMR (dev only)
     */
    static async Load<S extends Service<string, any, any> = Service>(
        service: MaybePromise<S | { default: S }>,
        module?: ViteImportMeta
    ): Promise<S> {
        const instance = ServiceManager.instance;

        const _service = await (async () => {
            let svc = await service;
            if (svc && typeof svc === 'object' && 'default' in svc) svc = (svc as any).default;
            return svc as S;
        })();

        const hot = module?.hot ?? _service.hmr?.hot;

        // Same definition registered again: nothing to do (important: don't register HMR twice).
        const existing = instance.services.get(_service.name);
        if (existing === _service) return _service;

        // A *different* definition under a registered name. Outside HMR, the first registration wins.
        // During HMR this is the edited module re-executing (Vite does not treat library-registered
        // `hot.accept` as a boundary, so SSR re-runs the module): swap the new definition in.
        let releaseGate: (() => void) | undefined;
        if (existing) {
            if (!hot) return _service;
            const name = _service.name;
            instance.reloadGates.set(name, new Promise<void>((resolve) => {
                releaseGate = () => {
                    instance.reloadGates.delete(name);
                    resolve();
                };
            }));
            // Keep a router the new definition still uses (e.g. imported from an unchanged module).
            await ServiceManager.Reload(name, {resetRouter: existing.route !== _service.route});
        }

        try {
            await ServiceManager.register(_service);
        } finally {
            releaseGate?.();
        }

        if (hot) ServiceManager.attachHmr(_service, hot, module);

        return _service;
    }

    /**
     * Register a service and its dependencies, running `load()` hooks.
     */
    private static async register(_service: Service): Promise<void> {
        const instance = ServiceManager.instance;
        const loadingStack = new Set<string>();

        const loadServiceRecursively = async (svc: Service): Promise<void> => {
            if (instance.services.has(svc.name)) return;
            if (loadingStack.has(svc.name)) {
                throw new ServiceError(500, `Circular dependency detected involving service '${svc.name}'`);
            }
            loadingStack.add(svc.name);

            // Load dependencies first
            if (svc.dependsOn?.length) {
                await Promise.all(
                    svc.dependsOn.map(async (depName) => {
                        const dep = instance.services.get(depName as string);
                        if (!dep) throw new ServiceError(500, `Dependency '${String(depName)}' of service '${svc.name}' not found`);
                        await loadServiceRecursively(dep);
                    })
                );
            }

            // Load this service
            if (svc.load && !instance.loadingPromises.has(svc.name)) {
                const loadPromise = Promise.resolve(svc.load())
                    .catch((error) => {
                        console.error(`Failed to load service '${svc.name}':`, error);
                        throw new ServiceError(500, `Service '${svc.name}' failed to load`);
                    })
                    .finally(() => {
                        instance.loadingPromises.delete(svc.name);
                        loadingStack.delete(svc.name);
                    });

                instance.loadingPromises.set(svc.name, loadPromise);
                await loadPromise;
            }

            instance.services.set(svc.name, svc);
        };

        await loadServiceRecursively(_service);
    }

    /**
     * Wire Vite HMR hooks for a registered service.
     */
    private static attachHmr(_service: Service, hot: NonNullable<ViteImportMeta['hot']>, module?: ViteImportMeta): void {
        const instance = ServiceManager.instance;
        // Store the service name in hot data so disposal can clean it
        hot.data.serviceName = _service.name;

        // NOTE: dispose runs synchronously the moment Vite invalidates this module
        // (i.e. as soon as the file is saved), while accept only resolves once the
        // replacement module has finished recompiling — a real wall-clock gap. So we
        // must NOT unregister the service here; doing so would leave the gateway with
        // no entry for this service name for the entire recompile window, turning every
        // in-flight request into a spurious 404/403. Reload + unregister happens in
        // accept instead, right before the replacement is ready, and is gated so any
        // request racing that tiny window waits instead of erroring.
        hot.dispose(() => {
        });

        // When the module updates, accept it and re-load the updated default export
        hot.accept(async (newModule: any) => {
            const name = _service.name;

            let release: () => void = () => {
            };
            instance.reloadGates.set(name, new Promise<void>((resolve) => {
                release = resolve;
            }));

            try {
                // newModule is the updated module namespace (or undefined). Support either:
                //  - export default await ServiceManager.Load(...)
                //  - export default ServiceManager.Load(...).finally(...)
                //  - export default { name, route, ... }
                let next = await (newModule?.default ?? newModule);
                if (next && typeof next === 'object' && 'default' in next) next = await next.default;
                const current = instance.services.get(name);
                if (!next || current === next) return; // already swapped in by re-execution

                await ServiceManager.Reload(name, {resetRouter: current?.route !== next.route});
                await ServiceManager.Load(next, module);
            } finally {
                instance.reloadGates.delete(name);
                release();
            }
        });
    }


    /**
     * Reload a service during HMR:
     * - Runs cleanup() if present
     * - Removes service from registry
     */
    static async Reload(name: string, options: { resetRouter?: boolean } = {}): Promise<void> {
        const instance = ServiceManager.instance;
        const service = instance.services.get(name);
        if (!service) return;

        // cleanup hook
        if (service.cleanup) {
            try {
                await service.cleanup();
            } catch (err) {
                console.warn(`Cleanup for service '${name}' failed:`, err);
            }
        }

        // unregister router routes (critical for HMR)
        if (options.resetRouter !== false && service.route instanceof ServiceRouter) {
            try {
                service.route.reset();
            } catch (err) {
                console.warn(`Failed to reset router for service '${name}':`, err);
            }
        }

        instance.services.delete(name);
        instance.loadingPromises.delete(name);

        console.debug(`[ServiceManager] Unregistered service: ${name}`);
    }


    /**
     * Unregister every service, running each `cleanup()` and resetting `ServiceRouter` routes.
     *
     * Intended for test isolation, since the registry is a process-wide singleton.
     * Gateway allow-lists are left untouched (they belong to the gateways, not the registry).
     */
    static async Reset(): Promise<void> {
        const instance = ServiceManager.instance;
        await Promise.all([...instance.services.keys()].map((name) => ServiceManager.Reload(name)));
        instance.services.clear();
        instance.loadingPromises.clear();
    }

    /**
     * Names of the currently registered services.
     */
    static get Registered(): string[] {
        return [...ServiceManager.instance.services.keys()];
    }

    /**
     * Set app-wide settings, such as the default OpenAPI settings of gateways that serve a
     * document. Each call merges into the current settings (an `openapi` object into the current
     * one, like a gateway's own settings), so the Vite plugin's settings can be extended in
     * `hooks.server.ts`, e.g. with a `toJSONSchema` converter.
     *
     * With `{ defaults: true }`, `config` goes under the current settings instead of over them,
     * so it only fills what isn't set yet. The Vite plugin uses this, so a re-run of
     * `virtual:service-manager` during dev doesn't undo settings made in `hooks.server.ts`.
     *
     * ```ts
     * ServiceManager.Configure({ openapi: { info: { title: 'API', version: '1.0.0' } } });
     * ```
     */
    static Configure(config: ServiceManagerConfig, options: { defaults?: boolean } = {}): void {
        const current = ServiceManager.instance.config;
        ServiceManager.instance.config = options.defaults ? mergeConfig(config, current) : mergeConfig(current, config);
    }

    /** The settings of {@link ServiceManager.Configure}. */
    static get Config(): Readonly<ServiceManagerConfig> {
        return ServiceManager.instance.config;
    }

    /**
     * A registered service definition by name, or `undefined`.
     */
    static Get<T extends keyof App.Services>(name: T): App.Services[T] | undefined;
    static Get(name: string): Service | undefined;
    static Get(name: string): Service | undefined {
        return ServiceManager.instance.services.get(name);
    }

    /**
     * Helpers to select a service name from params or querystring.
     */
    static readonly ServiceSelector = {
        params: (name: string = 'service_name'): ServiceSelectorFn => {
            const selector = async (event: RequestEvent): Promise<Service> => {
                // @ts-ignore
                const serviceName = event.params[name];
                if (!serviceName) throw error(400, {message: `Service parameter '${name}' is required`});

                const service = await ServiceManager.resolveService(serviceName);
                if (!service) throw error(404, {message: `Service '${serviceName}' not found`});

                return service;
            };
            // Lets a gateway serve its OpenAPI document in place of a service name.
            paramSelectors.set(selector, name);
            return selector;
        },
        query: (name: string = 'service_name') => async (event: RequestEvent): Promise<Service> => {
            const serviceName = event.url.searchParams.get(name);
            if (!serviceName) throw error(400, {message: `Service query parameter '${name}' is required`});

            const service = await ServiceManager.resolveService(serviceName);
            if (!service) throw error(404, {message: `Service '${serviceName}' not found`});

            return service;
        }
    };

    /**
     * Look up a service by name, waiting out an in-progress HMR reload (dev only) instead
     * of treating the gap as "service doesn't exist".
     */
    private static async resolveService(serviceName: string): Promise<Service | undefined> {
        const instance = ServiceManager.instance;

        let service = instance.services.get(serviceName);
        if (service) return service;

        const gate = instance.reloadGates.get(serviceName);
        if (gate) {
            await gate;
            service = instance.services.get(serviceName);
        }

        return service;
    }

    /**
     * Create a gateway endpoint for SvelteKit route files.
     *
     * Example usage:
     * ```ts
     * const { endpoint } = ServiceManager.Base({ accessKey: 'api:v1', access: ['ping'] });
     * export const { fallback } = endpoint;
     * ```
     *
     * The legacy `Base(selector, options)` signature is still supported.
     */
    static Base(options?: GatewayOptions): ServiceEndpoint;
    static Base(
        serviceSelector?: ServiceSelectorFn,
        options?: Omit<GatewayOptions, 'selector'>
    ): ServiceEndpoint;
    static Base(
        selectorOrOptions?: ServiceSelectorFn | GatewayOptions,
        maybeOptions?: Omit<GatewayOptions, 'selector'>
    ): ServiceEndpoint {
        const options: GatewayOptions = typeof selectorOrOptions === 'function'
            ? {...maybeOptions, selector: selectorOrOptions}
            : {...maybeOptions, ...selectorOrOptions};
        const serviceSelector = options.selector ?? ServiceManager.ServiceSelector.params('service_name');
        /** The param a `[service_name]`-style gateway reads the service name from. */
        const nameParam = paramSelectors.get(serviceSelector);
        const instance = ServiceManager.instance;

        // Each call site gets its own isolated allowlist unless it opts into sharing
        // by passing an explicit accessKey. A shared literal default here previously
        // caused unrelated Base() calls (e.g. the services gateway and the .well-known
        // gateway) to clobber each other's access() list, since access() clears the
        // whole Set before repopulating it.
        const key = options?.accessKey ?? `__anon_${ServiceManager.anonAccessKeyCounter++}`;

        // IMPORTANT: not a closure Set — it lives on the singleton
        const accessList = instance.getAccessList(key);
        if (options.access) {
            accessList.clear();
            for (const name of options.access) accessList.add(name as string);
        }

        /**
         * The OpenAPI document, when `event` asks for it (see {@link GatewayOptions.openapi}).
         * `selected` is the service the gateway's selector picked (already checked against the
         * access list). Gateways that select by a route param look before selecting, since the
         * document takes the place of a service name.
         */
        const openAPIResponse = async (event: RequestEvent, selected?: Service): Promise<Response | undefined> => {
            if (!options.openapi) return;
            if (event.request.method !== 'GET' && event.request.method !== 'HEAD') return;
            // Read per request: Configure() may run after this gateway is created (or on HMR).
            const shared = instance.config.openapi || undefined;
            const settings = options.openapi === true ? shared : mergeOpenAPIOptions(shared, options.openapi);
            const {path: rawPath, services, ...document} = settings ?? {};
            const path = (rawPath ?? '').replace(/^\/+|\/+$/g, '') || 'openapi.json';
            const {route} = ServiceManager.createServiceRequest(event);
            let documented: OpenAPIServiceEntry[];
            let entryPoint: string | undefined;

            if (selected) {
                // One service mounted here: the document sits among its routes. Only the
                // gateway's own `services` apply: shared ones are meant for `[service_name]` gateways.
                if (route.service !== `/${path}`) return;
                const own = typeof options.openapi === 'object' ? options.openapi.services : undefined;
                documented = own
                    ? own.map((entry) => isOpenAPIMount(entry) ? entry : {service: entry, path: route.base})
                    : [{service: selected, path: route.base}];
            } else {
                // `[service_name]` gateway: the document's first segment takes the place of a service name.
                const [first, ...rest] = path.split('/');
                // @ts-ignore
                if (event.params[nameParam] !== first || !route.base.endsWith(`/${first}`)) return;
                if (route.service !== `/${rest.join('/')}`) return;
                entryPoint = route.base.slice(0, -(first.length + 1));
                documented = services ? [...services] : [...accessList];
            }

            if (!document.info) {
                throw new Error('OpenAPI: `info` is required (title and version): set it on the gateway, '
                    + 'with ServiceManager.Configure, or with the Vite plugin\'s `openapi` option.');
            }
            // Only what this gateway exposes, whatever `services` lists, and only names that are
            // registered (a service may still be loading).
            documented = documented.filter((entry) => {
                const ref = openAPIServiceRef(entry);
                const name = typeof ref === 'string' ? ref : ref.name;
                return accessList.has(name) && (typeof ref !== 'string' || ServiceManager.Get(ref) !== undefined);
            });

            const {createOpenAPIDocument} = await import('../openapi/index.js');
            return Response.json(createOpenAPIDocument({...document, info: document.info, services: documented, entryPoint}));
        };

        const handle: RequestHandler = async (event) => {
            try {
                if (nameParam !== undefined) {
                    const docs = await openAPIResponse(event);
                    if (docs) return docs;
                }

                let service: Service;
                try {
                    service = await serviceSelector(event);
                } catch (err) {
                    if (isHttpError(err) && err.status === 404) {
                        throw error(403, {message: 'Service is not accessible'});
                    }
                    throw err;
                }

                if (!accessList.has(service.name)) throw error(403, {message: 'Service is not accessible'});

                if (nameParam === undefined) {
                    const docs = await openAPIResponse(event, service);
                    if (docs) return docs;
                }

                if (!service.route) throw error(503, {message: `Service '${service.name}' has no route handler`});

                const serviceRequest = ServiceManager.createServiceRequest(event);

                if (service.route instanceof ServiceRouter) return await service.route.handle(serviceRequest);

                if (typeof service.route === 'function') return await service.route(serviceRequest);

                const handler = service.route[event.request.method as RequestMethods];
                if (!handler) throw error(405, {message: `Method ${event.request.method} not allowed`});

                return await handler(serviceRequest);
            } catch (err) {
                // A thrown Response is an answer, not a failure (SvelteKit would turn it into a 500).
                if (err instanceof Response) return err;
                if (err instanceof ServiceError) throw error(err.status, {message: err.message});
                throw err;
            }
        };

        const endpoint = createEndpointHandlers(handle);

        return {
            access: (...keys: (keyof App.Services)[]): void => {
                accessList.clear();
                keys.forEach(k => accessList.add(k as string));
            },
            endpoint
        };
    }

    /**
     * Convert a gateway RequestEvent into a service-relative {@link ServiceRequestEvent}.
     *
     * This method rewrites `event.url.pathname` so that service routers see only the service path,
     * not the full gateway path.
     */
    private static createServiceRequest(event: RequestEvent): ServiceRequestEvent {
        const requestedFullPath = event.url.pathname.split('/').filter(Boolean);

        // Derive base/catch positions from route id segments (keeps compatibility with your current approach)
        const routeId =
            event.route.id
                ?.split('/')
                .filter(Boolean)
                .filter((e) => !(e.startsWith('(') && e.endsWith(')'))) ?? [];

        const catchAllIndex = routeId.findIndex((segment) => segment.startsWith('[...'));
        if (catchAllIndex === -1) {
            throw new Error('Route must have a catch-all segment [...] at the end');
        }

        const basePathParts = requestedFullPath.slice(0, catchAllIndex);
        const basePath = '/' + (basePathParts.length > 0 ? basePathParts.join('/') : '');

        const servicePathParts = requestedFullPath.slice(catchAllIndex);
        const servicePath = servicePathParts.length > 0 ? '/' + servicePathParts.join('/') : '/';

        const serviceURL = new URL(event.url);
        serviceURL.pathname = servicePath;

        return {
            ...event,
            url: serviceURL,
            route: {
                ...event.route,
                service: servicePath,
                base: basePath,
                serviceURL,
                baseURL: new URL(basePath, event.url),
                originalURL: new URL(event.url)
            }
        } as ServiceRequestEvent;
    }

    /**
     * Call a service-local function (or retrieve a local value).
     *
     * This is an in-process call (no HTTP).
     */
    static Internal<T extends keyof App.Services>(
        name: T,
        ...args: ServiceLocalParameters<T>
    ): ServiceLocalReturn<T> {
        const service = ServiceManager.instance.services.get(name as string);
        if (!service) throw new ServiceError(404, `Service '${name}' not found`);

        if (!service.local) throw new ServiceError(503, `Service '${name}' has no local handler`);

        if (typeof service.local === 'function') {
            return service.local(...(args as any[]));
        }

        return service.local as ServiceLocalReturn<T>;
    }

    /**
     * Default HTTP entrypoint path used by clients.
     */
    static get EntryPoint() {
        return process.env['PUBLIC_SERVICE_ENTRYPOINT'] ?? '/api/v1/services';
    }
}

/**
 * Small JSON response helpers for service endpoints and actions.
 *
 * Bodies follow SvelteKit's `ActionResult` wire format, so service routes can be used as
 * `<form action>` targets with `use:enhance`, and parsed with `deserialize` from `$app/forms`.
 */
export const Action = {
    success: <T extends Record<string, any> | undefined = undefined>(
        code: number = 200,
        data?: T
    ): TypedResponse<{ type: 'success'; status: number; data: T }> =>
        new Response(
            JSON.stringify({
                data: data ? stringify(data) : undefined,
                type: 'success',
                status: code
            }),
            {
                status: code,
                headers: {'Content-Type': 'application/json'}
            }
        ),

    redirect: (code: number = 302, location: string): TypedResponse<never> =>
        new Response(
            JSON.stringify({
                location,
                type: 'redirect',
                status: code
            }),
            {
                status: code,
                headers: {'Content-Type': 'application/json'}
            }
        ),

    /**
     * `error` carries the plain `App.Error` (what SvelteKit's `enhance`/`applyAction` read);
     * `data` keeps the devalue-encoded copy for backwards compatibility.
     */
    error: (code: number = 500, err: App.Error): TypedResponse<never> =>
        new Response(
            JSON.stringify({
                error: err,
                data: stringify(err),
                type: 'error',
                status: code
            }),
            {
                status: code,
                headers: {'Content-Type': 'application/json'}
            }
        ),

    fail: (code: number = 400, data: Record<string, any>): TypedResponse<never> =>
        new Response(
            JSON.stringify({
                data: stringify(data),
                type: 'failure',
                status: code
            }),
            {
                status: code,
                headers: {'Content-Type': 'application/json'}
            }
        )
} as const;

/** Create a new {@link ServiceRouter}. */
export const Router = ServiceRouter.New;

/**
 * Identity helper that infers a service's exact type (including its literal `name`),
 * for use in `App.Services`.
 *
 * ```ts
 * const service = defineService({ name: 'ping', route: router });
 * export type PingService = typeof service;
 * export default registerService(service, import.meta);
 * ```
 */
export const defineService = <const S extends Service<string, any, any>>(service: S): S => service;

/**
 * Register a service (alias of {@link ServiceManager.Load}). Pass `import.meta` for Vite HMR.
 */
export const registerService: typeof ServiceManager.Load = (service, module) => ServiceManager.Load(service, module);

/**
 * Create gateway request handlers for a SvelteKit route (alias of {@link ServiceManager.Base}).
 *
 * ```ts
 * // src/routes/api/v1/services/[service_name]/[...catch]/+server.ts
 * export const { fallback } = createGateway({ accessKey: 'api:v1', access: ['ping'] }).endpoint;
 * ```
 */
export const createGateway = (options?: GatewayOptions): ServiceEndpoint => ServiceManager.Base(options);

/**
 * Call a service's `local` function, or read its `local` value, in-process
 * (alias of {@link ServiceManager.Internal}).
 */
export const callService = ServiceManager.Internal;

/**
 * Call a service's `local` function in-process.
 * @deprecated Use {@link callService}. The `Service` value export collides with the `Service` type.
 */
export const Service = ServiceManager.Internal;
/** Export default service entrypoint. */
export const EntryPoint = ServiceManager.EntryPoint;

export {WebHTTPServer, WebProxyServer};

/**
 * @deprecated Use {@link WebHTTPServer}.
 */
export const Server = WebHTTPServer;
/**
 * @deprecated Use {@link WebProxyServer}. `Proxy` shadows the global `Proxy` constructor.
 */
export const Proxy = WebProxyServer;
/** Export middleware helper. */
export const middleware = mWare;

export {fail, error, json, text, html, file, isHttpErrorLike, isRedirectLike, createRequestEvent, controlFlowToResponse, SchemaValidationError} from './helpers/index.js';
export type * from './helpers/index.js';

/** @deprecated Use `WebHTTPServer`. */
export type Server = InstanceType<typeof WebHTTPServer>;
