import * as public_env from "$app/env/public";
import {parse as devalueParse} from "devalue";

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
export const Service = (service: PublicServices, config: Partial<{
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

    return ({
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
}
