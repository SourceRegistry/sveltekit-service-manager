import * as public_env from "$app/env/public";
import {parse as devalueParse} from "devalue";
import type {RouteDefs} from "../server/index.js";

// SvelteKit 3 only exposes env vars declared in the app's `src/env.ts`.
// Consumers that want to override the entrypoint declare `PUBLIC_SERVICE_ENTRYPOINT` there with `public: true`.
const env = public_env as Record<string, string | undefined>;

export type PublicServices = {
    [K in keyof App.Services]: 'route' extends keyof App.Services[K] ? K : never;
}[keyof App.Services];

export type ServiceRouteOptions = Partial<{
    includeSearchParams: boolean,
    fullUrl: boolean
}>;

/**
 * Body accepted by {@link Service} `raw()`/`call()`.
 *
 * Plain objects and arrays are JSON-encoded. Everything else (`FormData`, `Blob`,
 * `URLSearchParams`, `ArrayBuffer`, streams, strings) is passed to `fetch` untouched.
 */
export type ServiceRequestBody = Record<string, unknown> | unknown[] | BodyInit | null;

/** Query values accepted by the typed client methods. */
export type ServiceQueryInput =
    | URLSearchParams
    | Record<string, string | number | boolean | null | undefined | ReadonlyArray<string | number | boolean>>;

/**
 * Route map of a public service, read from its `ServiceRouter` type in `App.Services`.
 * Routers built by chaining (`Router().GET(...).POST(...)`) carry their routes; others give `{}`.
 */
export type ServiceRoutes<N> = 0 extends (1 & N)
    ? any
    : N extends keyof App.Services
        ? App.Services[N] extends { route?: infer R }
            ? NonNullable<R> extends { readonly '~types'?: { readonly routes: infer D } }
                ? (D extends RouteDefs ? D : {})
                : {}
            : {}
        : {};

type ClientMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Paths registered for a method, e.g. `'/users/[id]'`. */
export type ServicePaths<R, M extends string> = {
    [K in keyof R & string]: K extends `${M} ${infer P}` ? P : never
}[keyof R & string];

type RouteInfoFor<R, M extends string, P extends string> = `${M} ${P}` extends keyof R ? R[`${M} ${P}`] : never;

type ParamsOption<I> = I extends { params: infer Params }
    ? keyof Params extends never
        ? { params?: Record<string, never> }
        : {} extends Params ? { params?: Params } : { params: Params }
    : {};

type QueryOption<I> = I extends { query: infer Query }
    ? [Query] extends [undefined]
        ? { query?: ServiceQueryInput }
        : {} extends Query ? { query?: Query } : { query: Query }
    : {};

type BodyOption<I> = I extends { body: infer Body }
    ? [Body] extends [undefined]
        ? { body?: ServiceRequestBody }
        : { body: Body }
    : {};

/**
 * Options for a typed request: path params, query, body (each typed from the route) and extra `fetch` init.
 */
export type ServiceRequestOptions<I> = ParamsOption<I> & QueryOption<I> & BodyOption<I> & {
    init?: Omit<RequestInit, 'body' | 'method'>;
};

type RequestArgs<I> = {} extends ServiceRequestOptions<I>
    ? [options?: ServiceRequestOptions<I>]
    : [options: ServiceRequestOptions<I>];

type RouteResult<I> = I extends { output: infer O } ? O : unknown;

/** A typed request method (`get`, `post`, ...) for one HTTP method. */
export interface TypedServiceMethod<R, M extends ClientMethod> {
    <P extends ServicePaths<R, M>>(
        path: P,
        ...args: RequestArgs<RouteInfoFor<R, M, P>>
    ): Promise<RouteResult<RouteInfoFor<R, M, P>>>;
}

/** Untyped fallback for services whose routes are not known at the type level. */
export interface LooseServiceMethod {
    <R = any>(
        path: `/${string}`,
        options?: {
            params?: Record<string, string | number | undefined>;
            query?: ServiceQueryInput;
            body?: ServiceRequestBody;
            init?: Omit<RequestInit, 'body' | 'method'>;
        }
    ): Promise<R>;
}

type IsLoose<R> = 0 extends (1 & R) ? true : [keyof R] extends [never] ? true : string extends keyof R ? true : false;

/**
 * Typed request methods of a service client. Paths use the route pattern
 * (`'/users/[id]'`), with params passed separately and filled in for you.
 */
export type ServiceMethods<R> = {
    [M in ClientMethod as Lowercase<M>]: IsLoose<R> extends true ? LooseServiceMethod : TypedServiceMethod<R, M>
};

/**
 * Fill a route pattern (`/users/[id]/[[tab]]/[...rest]`) with params.
 * Values are URI-encoded (rest params per segment); absent optional params drop their segment.
 */
export const fillServicePath = (pattern: string, params: Record<string, unknown> = {}): string => {
    const out: string[] = [];
    for (const segment of pattern.split('/').filter(Boolean)) {
        let inner: string;
        let optional = false;
        let rest = false;
        if (segment.startsWith('[[') && segment.endsWith(']]')) {
            inner = segment.slice(2, -2);
            optional = true;
        } else if (segment.startsWith('[...') && segment.endsWith(']')) {
            inner = segment.slice(4, -1);
            rest = true;
        } else if (segment.startsWith('[') && segment.endsWith(']')) {
            inner = segment.slice(1, -1);
        } else {
            out.push(segment);
            continue;
        }

        const name = inner.split('=')[0];
        const value = params[name];
        if (value === undefined || value === null || value === '') {
            if (optional) continue;
            throw new Error(`Missing route param "${name}" for '${pattern}'.`);
        }
        out.push(rest
            ? String(value).split('/').map(encodeURIComponent).join('/')
            : encodeURIComponent(String(value)));
    }
    return out.length ? `/${out.join('/')}` : '';
};

/**
 * Serialize a query object. Arrays become repeated keys; `null`/`undefined` are skipped.
 */
export const toServiceSearch = (query?: ServiceQueryInput): string => {
    if (!query) return '';
    const search = query instanceof URLSearchParams ? new URLSearchParams(query) : new URLSearchParams();
    if (!(query instanceof URLSearchParams)) {
        for (const [key, value] of Object.entries(query)) {
            if (value === undefined || value === null) continue;
            if (Array.isArray(value)) for (const item of value) search.append(key, String(item));
            else search.append(key, String(value));
        }
    }
    const qs = search.toString();
    return qs ? `?${qs}` : '';
};

const ACTION_RESULT_TYPES = new Set(['success', 'failure', 'redirect', 'error']);

const isPlainObject = (value: unknown): value is Record<string, unknown> | unknown[] => {
    if (value === null || typeof value !== 'object') return false;
    if (Array.isArray(value)) return true;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
};

/**
 * Decode the devalue-encoded `data` field of an `Action.*` response body.
 *
 * Bodies that are not shaped like an action result are returned untouched.
 */
const decodeActionResult = (body: unknown): unknown => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
    const result = body as Record<string, unknown>;
    if (typeof result.type !== 'string' || !ACTION_RESULT_TYPES.has(result.type)) return body;
    if (typeof result.status !== 'number') return body;
    if (typeof result.data !== 'string') return body;
    try {
        return {...result, data: devalueParse(result.data)};
    } catch {
        return body;
    }
};

const isJsonContentType = (contentType: string | null): boolean => {
    if (!contentType) return false;
    const mime = contentType.split(';')[0].trim().toLowerCase();
    return mime === 'application/json' || mime.endsWith('+json');
};

/**
 * Read a response body: JSON (with action results decoded), text, or `undefined` when empty.
 */
const readBody = async (res: Response): Promise<unknown> => {
    if (res.status === 204 || res.status === 205 || res.status === 304) return undefined;
    const raw = await res.text();
    if (raw.length === 0) return undefined;
    if (isJsonContentType(res.headers.get('content-type'))) {
        try {
            return decodeActionResult(JSON.parse(raw));
        } catch {
            return raw;
        }
    }
    return raw;
};

export class ServiceError extends Error {

    get name() {
        return this.res.statusText
    }

    get code() {
        return this.res.status
    }

    get response() {
        return this.res
    }

    private _data: unknown
    get data() {
        return this._data;
    }

    static async Create(res: Response): Promise<ServiceError> {
        const error = new ServiceError(res);
        error._data = await readBody(res);
        return error;
    }

    /**
     * Resolve with the response when it is OK, otherwise reject with a {@link ServiceError}.
     */
    static async Check(res: Response): Promise<Response> {
        if (res.ok) return res;
        throw await ServiceError.Create(res);
    }

    constructor(private readonly res: Response) {
        super(`Service request failed: ${res.status} ${res.statusText}`.trim());
    }
}

export const publicBaseEntryPoint = env.PUBLIC_SERVICE_ENTRYPOINT ?? '/api/v1/services'

/**
 * This method is used to call the services that expose routes to the client
 * @param service name of the service
 * @param config
 * @constructor
 */
export const Service = <N extends PublicServices>(service: N, config: Partial<{
    entryPoint: string,
    url: URL
    executor: typeof fetch,
    params: import("$app/state").Page['params']
}> = {}) => {
    let {entryPoint = publicBaseEntryPoint} = config;
    // Resolved per call so a later-patched global fetch (tests, polyfills) is respected.
    const execute: typeof fetch = (input, init) => (config.executor ?? globalThis.fetch)(input, init);
    if (entryPoint.includes("[")) {
        if (!config.params) throw new Error(`Client service call requires params to resolve '${entryPoint}'.`)
        Object.entries(config.params).forEach(([key, value]) =>
            entryPoint = entryPoint.replaceAll(`[${key}]`, value).replaceAll(`[...${key}]`, value)
        )
    }
    if (entryPoint.includes("[")) throw new Error(`Client service call requires params to resolve '${entryPoint}'.`)

    const _entryPoint = `${entryPoint}/${service}`

    const requireUrl = (): URL => {
        if (!config.url) throw new Error("config.url must be a valid URL.");
        return config.url;
    }

    const _route = (path: `/${string}`, options: ServiceRouteOptions = {}) => {
        const route = `${_entryPoint}${path}`;
        let resolvedRoute = route;

        if (options.includeSearchParams && config.url) {
            const hashIndex = route.indexOf("#");
            const baseRoute = hashIndex === -1 ? route : route.slice(0, hashIndex);
            const hash = hashIndex === -1 ? "" : route.slice(hashIndex);

            const queryIndex = baseRoute.indexOf("?");
            const pathname = queryIndex === -1 ? baseRoute : baseRoute.slice(0, queryIndex);
            const search = new URLSearchParams(queryIndex === -1 ? "" : baseRoute.slice(queryIndex + 1));

            config.url.searchParams.forEach((value, key) => {
                search.append(key, value);
            });

            const query = search.toString();
            resolvedRoute = `${pathname}${query ? `?${query}` : ""}${hash}`;
        }

        if (!options.fullUrl) return resolvedRoute;
        return new URL(resolvedRoute, requireUrl().origin).href;
    }

    const client = ({
        get entryPoint() {
            return _entryPoint;
        },
        route(path: `/${string}`, options: ServiceRouteOptions = {}) {
            return _route(path, options);
        },
        url(path: `/${string}`, options: Omit<ServiceRouteOptions, 'fullUrl'> = {}): URL {
            return new URL(_route(path, {...options, fullUrl: false}), requireUrl().origin);
        },
        /**
         * Low-level fetch against the service. Does not throw on non-2xx responses.
         *
         * Plain objects/arrays are JSON-encoded; other bodies are sent as-is.
         * Passing a body without a method defaults the method to `POST`.
         */
        raw(route: string, requestInit: Omit<RequestInit, 'body'> & { body?: ServiceRequestBody } = {}) {
            const {body, ...rest} = requestInit;
            const init: RequestInit = {...rest};

            if (body !== undefined && body !== null) {
                if (!init.method) init.method = 'POST';
                if (isPlainObject(body)) {
                    const headers = new Headers(rest.headers);
                    if (!headers.has('content-type')) headers.set('content-type', 'application/json');
                    init.headers = headers;
                    init.body = JSON.stringify(body);
                } else {
                    init.body = body as BodyInit;
                }
            }

            return execute(`${this.entryPoint}${route}`, init)
        },
        /**
         * Fetch the service and read the response.
         *
         * - Rejects with {@link ServiceError} on non-2xx responses.
         * - Resolves with parsed JSON (action results have their `data` decoded),
         *   text for non-JSON responses, or `undefined` for empty responses.
         */
        async call<R = any>(route: `/${string}`, data?: ServiceRequestBody, requestInit?: Omit<RequestInit, 'body'>): Promise<R> {
            const res = await ServiceError.Check(await this.raw(route, {
                ...requestInit,
                body: data,
            }));
            return await readBody(res) as R;
        }
    });

    const typed = (method: ClientMethod) => (
        path: string,
        options: {
            params?: Record<string, unknown>;
            query?: ServiceQueryInput;
            body?: ServiceRequestBody;
            init?: Omit<RequestInit, 'body' | 'method'>;
        } = {}
    ) => client.call(
        `${fillServicePath(path, options.params)}${toServiceSearch(options.query)}` as `/${string}`,
        options.body,
        {...options.init, method}
    );

    const methods = {
        get: typed('GET'),
        post: typed('POST'),
        put: typed('PUT'),
        patch: typed('PATCH'),
        delete: typed('DELETE')
    } as unknown as ServiceMethods<ServiceRoutes<N>>;

    return Object.assign(client, methods);
}
