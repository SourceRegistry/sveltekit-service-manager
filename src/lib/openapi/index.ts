import type {RequestHandler} from '@sveltejs/kit';
import {ServiceManager, ServiceRouter, type RequestMethods, type Service} from '../server/index.js';
import type {RouteSchemas, StandardSchemaV1} from '../server/helpers/schema.js';

/** A JSON Schema object (draft 2020-12, as used by OpenAPI 3.1). */
export type JSONSchema = Record<string, any>;

/** Minimal OpenAPI 3.1 document shape produced by {@link createOpenAPIDocument}. */
export interface OpenAPIDocument {
    openapi: '3.1.0';
    info: { title: string; version: string; description?: string };
    servers?: { url: string; description?: string }[];
    paths: Record<string, Record<string, OpenAPIOperation>>;
    tags?: { name: string; description?: string }[];
}

export interface OpenAPIOperation {
    operationId: string;
    tags: string[];
    parameters?: {
        name: string;
        in: 'path' | 'query';
        required: boolean;
        schema: JSONSchema;
        description?: string;
    }[];
    requestBody?: { required: boolean; content: Record<string, { schema: JSONSchema }> };
    responses: Record<string, { description: string; content?: Record<string, { schema: JSONSchema }> }>;
}

export interface OpenAPIOptions {
    info: OpenAPIDocument['info'];
    servers?: OpenAPIDocument['servers'];
    /**
     * Services to document: service definitions or registered service names.
     * Only `ServiceRouter` routes can be documented. Be explicit, since this is public API surface.
     */
    services: ReadonlyArray<Service<string, any, any> | (keyof App.Services & string) | string>;
    /**
     * Gateway path services are mounted under.
     * @default '/api/v1/services'
     */
    entryPoint?: string;
    /**
     * Convert a schema to JSON Schema when it doesn't implement Standard JSON Schema
     * (`schema['~standard'].jsonSchema`), e.g. `@valibot/to-json-schema`'s `toJsonSchema`.
     */
    toJSONSchema?: (schema: StandardSchemaV1, io: 'input' | 'output') => JSONSchema | undefined;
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
 * Response bodies are not described.
 */
export const createOpenAPIDocument = (options: OpenAPIOptions): OpenAPIDocument => {
    const entryPoint = (options.entryPoint ?? '/api/v1/services').replace(/\/$/, '');
    const doc: OpenAPIDocument = {
        openapi: '3.1.0',
        info: options.info,
        ...(options.servers ? {servers: options.servers} : {}),
        paths: {},
        tags: []
    };

    for (const entry of options.services) {
        const service = typeof entry === 'string' ? ServiceManager.Get(entry as string) as Service | undefined : entry;
        if (!service) throw new Error(`OpenAPI: service '${String(entry)}' is not registered.`);
        if (!(service.route instanceof ServiceRouter)) continue;

        doc.tags!.push({name: service.name});

        for (const route of collectRoutes(service.route)) {
            const paramsSchema = schemaToJSON(route.schemas?.params, options.toJSONSchema);
            const querySchema = schemaToJSON(route.schemas?.query, options.toJSONSchema);
            const bodySchema = schemaToJSON(route.schemas?.body, options.toJSONSchema);

            for (const variant of toOpenAPIPaths(route.path)) {
                const fullPath = `${entryPoint}/${service.name}${variant.path === '/' ? '' : variant.path}`;
                const operation: OpenAPIOperation = {
                    operationId: operationId(service.name, route.method, variant.path),
                    tags: [service.name],
                    responses: {'200': {description: 'Successful response'}}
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
                        content: {
                            'application/json': {schema: bodySchema},
                            'application/x-www-form-urlencoded': {schema: bodySchema},
                            'multipart/form-data': {schema: bodySchema}
                        }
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

                if (route.schemas && (route.schemas.params || route.schemas.query || route.schemas.body)) {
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
