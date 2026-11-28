import type {RequestHandler} from '@sveltejs/kit';
import {ServiceManager, ServiceRouter, type RequestMethods, type Service} from '../server/index.js';
import type {
    DocSchema,
    JSONSchema,
    RouteDocs,
    RouteDocsResponse,
    RouteSchemas,
    StandardSchemaV1
} from '../server/helpers/schema.js';

export type {DocSchema, JSONSchema, RouteDocs, RouteDocsResponse};

type SecurityRequirement = Record<string, string[]>;

/** Minimal OpenAPI 3.1 document shape produced by {@link createOpenAPIDocument}. */
export interface OpenAPIDocument {
    openapi: '3.1.0';
    info: { title: string; version: string; description?: string; [key: string]: unknown };
    servers?: { url: string; description?: string }[];
    security?: SecurityRequirement[];
    paths: Record<string, Record<string, OpenAPIOperation>>;
    components?: Record<string, Record<string, unknown>>;
    tags?: { name: string; description?: string }[];
    externalDocs?: { url: string; description?: string };
}

export interface OpenAPIOperation {
    operationId: string;
    tags: string[];
    summary?: string;
    description?: string;
    deprecated?: boolean;
    security?: SecurityRequirement[];
    parameters?: {
        name: string;
        in: 'path' | 'query';
        required: boolean;
        schema: JSONSchema;
        description?: string;
    }[];
    requestBody?: { required: boolean; description?: string; content: Record<string, { schema: JSONSchema }> };
    responses: Record<string, { description: string; content?: Record<string, { schema: JSONSchema }> }>;
}

type ServiceRef = Service<string, any, any> | (keyof App.Services & string) | string;

/** A service mounted somewhere else than `<entryPoint>/<name>`. */
export interface OpenAPIServiceMount {
    readonly service: ServiceRef;
    /**
     * Path the service's routes are served under, such as `/api/v1` for a service mounted with
     * `ServiceManager.Base()` in `src/routes/api/v1/[...catch]/+server.ts`.
     */
    readonly path: string;
    /** Tag of its operations (routes can override it with `openapi.tags`). @default the service name */
    readonly tag?: string;
}

export interface OpenAPIOptions {
    info: OpenAPIDocument['info'];
    servers?: OpenAPIDocument['servers'];
    /**
     * Services to document: service definitions, registered service names, or mounts for services
     * served under a path of their own. Only `ServiceRouter` routes can be documented. Be
     * explicit, since this is public API surface.
     */
    services: ReadonlyArray<ServiceRef | OpenAPIServiceMount>;
    /**
     * Gateway path services are mounted under.
     * @default '/api/v1/services'
     */
    entryPoint?: string;
    /**
     * Reusable components (`securitySchemes`, `schemas`, `responses`, ...), copied into the
     * document. Route docs can point at them with `{ $ref: '#/components/...' }`.
     */
    components?: OpenAPIDocument['components'];
    /** Security requirements of every operation; a route's `openapi.security` replaces them. */
    security?: OpenAPIDocument['security'];
    /** Tag descriptions, merged with the generated tags by name and kept first, in this order. */
    tags?: OpenAPIDocument['tags'];
    externalDocs?: OpenAPIDocument['externalDocs'];
    /**
     * Convert a schema to JSON Schema when it doesn't implement Standard JSON Schema
     * (`schema['~standard'].jsonSchema`), e.g. `@valibot/to-json-schema`'s `toJsonSchema`.
     */
    toJSONSchema?: (schema: StandardSchemaV1, io: 'input' | 'output') => JSONSchema | undefined;
}

/**
 * The `openapi` option of a gateway ({@link GatewayOptions}): the gateway serves the document at
 * `path`, next to the services it exposes, with paths matching where they are mounted.
 */
export interface GatewayOpenAPIOptions extends Omit<OpenAPIOptions, 'services' | 'entryPoint' | 'info'> {
    /** Required here or in the app-wide settings ({@link ServiceManager.Configure}). */
    info?: OpenAPIOptions['info'];
    /**
     * Path the document is served at, next to the services: `/api/v1/openapi.json` for a
     * single-service `Base(() => Api)` in `api/v1/[...catch]`, or `/api/v1/services/openapi.json`
     * for a `[service_name]` gateway. It may have several segments (`docs/openapi.json`); leading
     * and trailing slashes are ignored, and an empty path means the default.
     * @default 'openapi.json'
     */
    path?: string;
    /**
     * Services to document. Defaults to the gateway's access list on a `[service_name]` gateway,
     * or to the selected service on a gateway with another selector, mounted where the gateway
     * serves them. Services the gateway doesn't expose, and names not registered yet, are left out.
     * On a gateway with a selector other than `ServiceSelector.params`, only its own `services`
     * apply, not the app-wide ones.
     */
    services?: OpenAPIOptions['services'];
}

interface StandardJSONSchemaProps {
    readonly jsonSchema?: {
        readonly input?: (options: { target: string }) => JSONSchema;
        readonly output?: (options: { target: string }) => JSONSchema;
    };
}

/**
 * JSON Schema for a request schema: Standard JSON Schema if implemented, then `toJSONSchema`, then `{}`.
 */
const schemaToJSON = (
    schema: StandardSchemaV1 | undefined,
    convert: OpenAPIOptions['toJSONSchema']
): JSONSchema | undefined => {
    if (!schema) return undefined;
    const props = schema['~standard'] as StandardSchemaV1.Props & StandardJSONSchemaProps;
    try {
        const native = props.jsonSchema?.input?.({target: 'draft-2020-12'});
        if (native) return stripMeta(native);
    } catch {
        // fall through to the converter
    }
    const converted = convert?.(schema, 'input');
    return converted ? stripMeta(converted) : {};
};

const stripMeta = (schema: JSONSchema): JSONSchema => {
    const {$schema: _schema, ...rest} = schema;
    return rest;
};

const isStandardSchema = (schema: DocSchema): schema is StandardSchemaV1 =>
    typeof (schema as StandardSchemaV1)['~standard']?.validate === 'function';

/** JSON Schema for a documentation schema: Standard Schemas are converted, JSON Schema is used as is. */
const docSchemaToJSON = (schema: DocSchema, convert: OpenAPIOptions['toJSONSchema']): JSONSchema =>
    isStandardSchema(schema) ? schemaToJSON(schema, convert) ?? {} : schema;

const toList = (value: string | ReadonlyArray<string> | undefined, fallback: string): string[] =>
    value === undefined ? [fallback] : typeof value === 'string' ? [value] : [...value];

const docResponse = (response: RouteDocsResponse, convert: OpenAPIOptions['toJSONSchema']) => {
    if (typeof response === 'string') return {description: response};
    const {description, schema, contentType = 'application/json'} = response;
    return schema
        ? {description, content: {[contentType]: {schema: docSchemaToJSON(schema, convert)}}}
        : {description};
};

const resolveService = (entry: ServiceRef | OpenAPIServiceMount, entryPoint: string) => {
    const mount = typeof entry === 'object' && 'path' in entry && 'service' in entry ? entry : undefined;
    const ref = mount ? mount.service : (entry as ServiceRef);
    const service = typeof ref === 'string' ? ServiceManager.Get(ref as string) as Service | undefined : ref;
    if (!service) throw new Error(`OpenAPI: service '${String(ref)}' is not registered.`);
    // Path keys must start with '/': `api/v1/` and `/api/v1` both become `/api/v1` (`/` becomes '').
    const mountPath = mount?.path.replace(/^\/*/, '/').replace(/\/+$/, '');
    return {
        service,
        basePath: mountPath ?? `${entryPoint}/${service.name}`,
        tag: mount?.tag ?? service.name
    };
};

interface CollectedRoute {
    method: RequestMethods;
    path: string;
    schemas?: RouteSchemas;
    isAction: boolean;
}

const joinPath = (prefix: string, path: string) => {
    if (path === '/' || path === '') return prefix || '/';
    return `${prefix}${path.startsWith('/') ? path : `/${path}`}`;
};

/** Every route of a router, including nested routers, with full service-relative paths. */
const collectRoutes = (router: ServiceRouter<any, any>, prefix = ''): CollectedRoute[] => {
    const out: CollectedRoute[] = router.routes.map((route) => ({
        method: route.method,
        path: joinPath(prefix, route.path),
        schemas: route.schemas,
        isAction: route.isAction
    }));
    for (const nested of router.nestedRouters) {
        out.push(...collectRoutes(nested.router, joinPath(prefix, nested.prefix)));
    }
    return out;
};

interface PathParam {
    name: string;
}

/**
 * Convert a route pattern to OpenAPI paths. Optional `[[param]]` segments produce one path
 * with and one without the segment, because OpenAPI path params are always required.
 */
const toOpenAPIPaths = (path: string): { path: string; params: PathParam[] }[] => {
    let variants: { segments: string[]; params: PathParam[] }[] = [{segments: [], params: []}];

    for (const segment of path.split('/').filter(Boolean)) {
        let inner: string | undefined;
        let optional = false;
        if (segment.startsWith('[[') && segment.endsWith(']]')) {
            inner = segment.slice(2, -2);
            optional = true;
        } else if (segment.startsWith('[...') && segment.endsWith(']')) {
            inner = segment.slice(4, -1);
        } else if (segment.startsWith('[') && segment.endsWith(']')) {
            inner = segment.slice(1, -1);
        }

        if (inner === undefined) {
            variants = variants.map((v) => ({...v, segments: [...v.segments, segment]}));
            continue;
        }

        const name = inner.split('=')[0];
        const withParam = variants.map((v) => ({
            segments: [...v.segments, `{${name}}`],
            params: [...v.params, {name}]
        }));
        variants = optional ? [...variants, ...withParam] : withParam;
    }

    return variants.map((v) => ({path: `/${v.segments.join('/')}`, params: v.params}));
};

const operationId = (service: string, method: string, path: string) =>
    `${service}_${method.toLowerCase()}_${path.replace(/[{}]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '') || 'root'}`;

const VALIDATION_ERROR_SCHEMA: JSONSchema = {
    type: 'object',
    properties: {
        message: {type: 'string'},
        part: {type: 'string', enum: ['params', 'query', 'body']},
        issues: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    message: {type: 'string'},
                    path: {type: 'array', items: {type: ['string', 'number']}}
                },
                required: ['message']
            }
        }
    },
    required: ['message', 'part', 'issues']
};

/**
 * Build an OpenAPI 3.1 document for service routers.
 *
 * Paths, methods and path params come from the routes. Query params and request bodies are
 * described from route schemas when they can be turned into JSON Schema (see `toJSONSchema`).
 * Summaries, descriptions, response bodies, security and bodies of routes without a `body`
 * schema come from each route's `openapi` docs ({@link RouteDocs}).
 */
export const createOpenAPIDocument = (options: OpenAPIOptions): OpenAPIDocument => {
    const entryPoint = (options.entryPoint ?? '/api/v1/services').replace(/\/$/, '');
    const convert = options.toJSONSchema;
    const doc: OpenAPIDocument = {
        openapi: '3.1.0',
        info: options.info,
        ...(options.servers ? {servers: options.servers} : {}),
        ...(options.security ? {security: options.security} : {}),
        paths: {},
        ...(options.components ? {components: options.components} : {}),
        tags: [...(options.tags ?? [])],
        ...(options.externalDocs ? {externalDocs: options.externalDocs} : {})
    };
    const addTag = (name: string) => {
        if (!doc.tags!.some((tag) => tag.name === name)) doc.tags!.push({name});
    };

    for (const entry of options.services) {
        const {service, basePath, tag} = resolveService(entry, entryPoint);
        if (!(service.route instanceof ServiceRouter)) continue;

        for (const route of collectRoutes(service.route)) {
            const docs: RouteDocs = route.schemas?.openapi ?? {};
            if (docs.hidden) continue;

            const paramsSchema = schemaToJSON(route.schemas?.params, convert);
            const querySchema = schemaToJSON(route.schemas?.query, convert);
            const bodySchema = schemaToJSON(route.schemas?.body, convert);
            const tags = docs.tags ? [...docs.tags] : [tag];
            tags.forEach(addTag);

            const variants = toOpenAPIPaths(route.path);
            for (const [index, variant] of variants.entries()) {
                const fullPath = `${basePath}${variant.path === '/' ? '' : variant.path}` || '/';
                // A custom id names the first path; the ones an optional segment adds get its params.
                const id = docs.operationId
                    ? index === 0 ? docs.operationId : `${docs.operationId}_${variant.params.map((param) => param.name).join('_')}`
                    : operationId(service.name, route.method, variant.path);
                const operation: OpenAPIOperation = {
                    operationId: id,
                    tags,
                    ...(docs.summary ? {summary: docs.summary} : {}),
                    ...(docs.description ? {description: docs.description} : {}),
                    ...(docs.deprecated ? {deprecated: true} : {}),
                    ...(docs.security ? {security: docs.security.map((req) => ({...req}) as SecurityRequirement)} : {}),
                    responses: docs.responses
                        ? Object.fromEntries(Object.entries(docs.responses).map(([status, response]) => [status, docResponse(response, convert)]))
                        : {'200': {description: 'Successful response'}}
                };

                const parameters: NonNullable<OpenAPIOperation['parameters']> = variant.params.map(({name}) => ({
                    name,
                    in: 'path',
                    required: true,
                    schema: paramsSchema?.properties?.[name] ?? {type: 'string'}
                }));

                if (querySchema?.properties) {
                    const required = new Set<string>(querySchema.required ?? []);
                    for (const [name, schema] of Object.entries<JSONSchema>(querySchema.properties)) {
                        parameters.push({name, in: 'query', required: required.has(name), schema});
                    }
                }
                if (parameters.length) operation.parameters = parameters;

                if (bodySchema) {
                    operation.requestBody = {
                        required: true,
                        ...(docs.body?.description ? {description: docs.body.description} : {}),
                        content: {
                            'application/json': {schema: bodySchema},
                            'application/x-www-form-urlencoded': {schema: bodySchema},
                            'multipart/form-data': {schema: bodySchema}
                        }
                    };
                } else if (docs.body) {
                    const schema = docSchemaToJSON(docs.body.schema, convert);
                    operation.requestBody = {
                        required: docs.body.required ?? true,
                        ...(docs.body.description ? {description: docs.body.description} : {}),
                        content: Object.fromEntries(
                            toList(docs.body.contentType, 'application/json').map((type) => [type, {schema}])
                        )
                    };
                } else if (route.isAction) {
                    operation.requestBody = {
                        required: false,
                        content: {
                            'application/x-www-form-urlencoded': {schema: {type: 'object'}},
                            'multipart/form-data': {schema: {type: 'object'}}
                        }
                    };
                }

                const validates = route.schemas && (route.schemas.params || route.schemas.query || route.schemas.body);
                if (validates && !operation.responses['400']) {
                    operation.responses['400'] = {
                        description: 'Request validation failed',
                        content: {'application/json': {schema: VALIDATION_ERROR_SCHEMA}}
                    };
                }

                (doc.paths[fullPath] ??= {})[route.method.toLowerCase()] = operation;
            }
        }
    }

    return doc;
};

/**
 * A SvelteKit `GET` handler serving the OpenAPI document as JSON (built per request, so it
 * reflects HMR updates in dev).
 *
 * ```ts
 * // src/routes/api/v1/openapi.json/+server.ts
 * export const GET = openAPIHandler({ info: { title: 'API', version: '1.0.0' }, services: ['users'] });
 * ```
 */
export const openAPIHandler = (options: OpenAPIOptions): RequestHandler => () =>
    Response.json(createOpenAPIDocument(options));
