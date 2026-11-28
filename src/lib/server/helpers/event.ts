import * as cookie from 'cookie';
import {isHttpError, isRedirect, type Cookies as SVCookie, type RequestEvent} from '@sveltejs/kit';

/**
 * Minimal SvelteKit-compatible cookie implementation for non-SvelteKit servers.
 * Reads cookies from the incoming Request and collects Set-Cookie values for the outgoing response.
 */
export class Cookies implements SVCookie {
    private readonly requestCookies: Record<string, string | undefined>;
    private readonly setCookieHeader: (name: string, value: string, opts: cookie.SerializeOptions) => void;

    constructor(
        request: Request,
        setCookieHeader: (name: string, value: string, opts: cookie.SerializeOptions) => void,
        options?: cookie.ParseOptions
    ) {
        const cookieHeader = request.headers.get('cookie') ?? '';
        this.requestCookies = cookie.parseCookie(cookieHeader, options);
        this.setCookieHeader = setCookieHeader;
    }

    get(name: string): string | undefined {
        return this.requestCookies[name];
    }

    getAll(): { name: string; value: string }[] {
        return Object.entries(this.requestCookies)
            .filter((entry): entry is [string, string] => entry[1] !== undefined)
            .map(([name, value]) => ({ name, value }));
    }

    set(name: string, value: string, opts: cookie.SerializeOptions = {}): void {
        this.setCookieHeader(name, value, opts);
    }

    delete(name: string, opts: cookie.SerializeOptions = {}): void {
        this.set(name, '', { ...opts, maxAge: 0 });
    }

    parse(str: string, options?: cookie.ParseOptions): cookie.SetCookie {
        return cookie.parseSetCookie(str, options);
    }

    serialize(name: string, value: string, opts: cookie.SerializeOptions = {}): string {
        return cookie.stringifySetCookie({ path: '/', ...opts, name, value }, opts);
    }
}

const LOCAL_HOSTNAMES = ['localhost', '127.0.0.1', '::1', '[::1]'];

export interface CreateRequestEventOptions {
    getClientAddress?: () => string;
    /** Value or factory for `event.locals`. Factories are called once, lazily. */
    locals?: App.Locals | Record<string, any> | ((event: RequestEvent) => App.Locals | Record<string, any>);
    /** Value or factory for `event.platform`. Factories are called once, lazily. */
    platform?: App.Platform | Record<string, any> | ((event: RequestEvent) => App.Platform | Record<string, any>);
    params?: Record<string, string>;
    fetch?: typeof fetch;
    /** Called for every header passed to `event.setHeaders()` (in addition to collecting it). */
    onSetHeader?: (name: string, value: string) => void;
    /** Called with every serialized `Set-Cookie` value (in addition to collecting it). */
    onSetCookie?: (serialized: string) => void;
}

export interface CreatedRequestEvent {
    readonly event: RequestEvent<{}, null>;
    /** Headers collected through `event.setHeaders()`. */
    readonly headers: Map<string, string>;
    /** Serialized `Set-Cookie` values collected through `event.cookies`. */
    readonly setCookies: string[];
    /**
     * Apply collected `setHeaders`/cookies to a Response (returns a new Response).
     * Headers already present on the response win, like in SvelteKit.
     */
    finalize(response: Response): Response;
}

/**
 * Build a SvelteKit-like RequestEvent from a Fetch Request, outside of SvelteKit.
 *
 * Used by the standalone server and by `ServiceRouter.request()` for tests.
 */
export const createRequestEvent = (request: Request, options: CreateRequestEventOptions = {}): CreatedRequestEvent => {
    const requestUrl = new URL(request.url);
    const headers = new Map<string, string>();
    const setCookies: string[] = [];

    const cookies = new Cookies(request, (name, value, opts) => {
        const serialized = cookie.stringifySetCookie({
            path: '/',
            httpOnly: true,
            sameSite: 'lax',
            secure: !LOCAL_HOSTNAMES.includes(requestUrl.hostname),
            ...opts,
            name,
            value
        }, opts);
        setCookies.push(serialized);
        options.onSetCookie?.(serialized);
    });

    let _locals: any | undefined;
    let _platform: any | undefined;

    const event: RequestEvent<{}, null> = {
        isRemoteRequest: false,
        tracing: {current: undefined, enabled: false, root: undefined} as any,
        cookies,
        request,
        url: requestUrl,
        fetch: options.fetch ?? globalThis.fetch,
        getClientAddress: options.getClientAddress ?? (() => '127.0.0.1'),
        get locals() {
            if (_locals !== undefined) return _locals;
            const locals = options.locals;
            _locals = typeof locals === 'function' ? locals(this as any) : (locals ?? {});
            return _locals;
        },
        params: (options.params ?? {}) as {},
        get platform() {
            if (_platform !== undefined) return _platform;
            const platform = options.platform;
            _platform = typeof platform === 'function' ? platform(this as any) : platform;
            return _platform;
        },
        route: {id: null},
        isDataRequest: false,
        isSubRequest: false,
        setHeaders: (input: Record<string, string>) => {
            for (const [name, value] of Object.entries(input)) {
                headers.set(name.toLowerCase(), value);
                options.onSetHeader?.(name, value);
            }
        }
    };

    return {
        event,
        headers,
        setCookies,
        finalize(response: Response): Response {
            if (headers.size === 0 && setCookies.length === 0) return response;
            const merged = new Headers(response.headers);
            for (const [name, value] of headers) {
                if (!merged.has(name)) merged.set(name, value);
            }
            for (const value of setCookies) merged.append('set-cookie', value);
            return new Response(response.body, {
                status: response.status,
                statusText: response.statusText,
                headers: merged
            });
        }
    };
};

/**
 * Convert thrown control flow into a Response: a thrown `Response` as is, and SvelteKit's
 * `error()` / `redirect()` like SvelteKit does for endpoints. Returns `null` for anything else.
 */
export const controlFlowToResponse = (err: unknown): Response | null => {
    if (err instanceof Response) return err;
    if (isHttpError(err)) {
        const body = (err.body ?? {message: 'HttpError'}) as any;
        return new Response(JSON.stringify(body), {
            status: err.status,
            headers: {'Content-Type': 'application/json'}
        });
    }
    if (isRedirect(err)) {
        return new Response(null, {
            status: err.status,
            headers: {Location: err.location}
        });
    }
    return null;
};
