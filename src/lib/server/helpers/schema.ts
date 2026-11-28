/**
 * Standard Schema v1 (https://standardschema.dev), copied per the spec's recommendation so this
 * package needs no runtime dependency. Implemented by zod, valibot, arktype, effect schema and others.
 */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
    readonly '~standard': StandardSchemaV1.Props<Input, Output>;
}

export declare namespace StandardSchemaV1 {
    export interface Props<Input = unknown, Output = Input> {
        readonly version: 1;
        readonly vendor: string;
        readonly validate: (value: unknown) => Result<Output> | Promise<Result<Output>>;
        readonly types?: Types<Input, Output> | undefined;
    }

    export type Result<Output> = SuccessResult<Output> | FailureResult;

    export interface SuccessResult<Output> {
        readonly value: Output;
        readonly issues?: undefined;
    }

    export interface FailureResult {
        readonly issues: ReadonlyArray<Issue>;
    }

    export interface Issue {
        readonly message: string;
        readonly path?: ReadonlyArray<PropertyKey | PathSegment> | undefined;
    }

    export interface PathSegment {
        readonly key: PropertyKey;
    }

    export interface Types<Input = unknown, Output = Input> {
        readonly input: Input;
        readonly output: Output;
    }

    export type InferInput<Schema extends StandardSchemaV1> = NonNullable<Schema['~standard']['types']>['input'];
    export type InferOutput<Schema extends StandardSchemaV1> = NonNullable<Schema['~standard']['types']>['output'];
}

/** A JSON Schema object (draft 2020-12, as used by OpenAPI 3.1). */
export type JSONSchema = Record<string, any>;

/** A schema for documentation: a Standard Schema (converted to JSON Schema) or JSON Schema as is. */
export type DocSchema = StandardSchemaV1 | JSONSchema;

/** A documented response: its description, or a description with a body schema. */
export type RouteDocsResponse =
    | string
    | {
          readonly description: string;
          readonly schema?: DocSchema;
          /** @default 'application/json' */
          readonly contentType?: string;
      };

/**
 * OpenAPI documentation of a route. Only read by the OpenAPI generator; it changes nothing at
 * runtime. Useful where a route has no schemas (input parsed by hand) or for what schemas can't
 * say: summaries, responses, security.
 */
export interface RouteDocs {
    readonly summary?: string;
    readonly description?: string;
    /** Replaces the service tag. */
    readonly tags?: ReadonlyArray<string>;
    readonly operationId?: string;
    readonly deprecated?: boolean;
    /** Security requirements of this operation; `[]` marks it public under a document-wide `security`. */
    readonly security?: ReadonlyArray<Readonly<Record<string, ReadonlyArray<string>>>>;
    /** Request body, for routes that don't validate one with a `body` schema. */
    readonly body?: {
        readonly schema: DocSchema;
        readonly description?: string;
        /** @default true */
        readonly required?: boolean;
        /** @default 'application/json' */
        readonly contentType?: string | ReadonlyArray<string>;
    };
    /** Responses by status code (or `default`); replaces the generic `200`. */
    readonly responses?: Readonly<Record<string, RouteDocsResponse>>;
    /** Leave the route out of the document. */
    readonly hidden?: boolean;
}

/**
 * Schemas validating the parts of a request before a route handler runs, and the route's
 * OpenAPI documentation.
 */
export interface RouteSchemas {
    /** Validates route params (after matching). */
    readonly params?: StandardSchemaV1;
    /** Validates the query string, as an object (repeated keys become arrays). */
    readonly query?: StandardSchemaV1;
    /** Validates the request body: parsed JSON, form data as an object, or text. */
    readonly body?: StandardSchemaV1;
    /** OpenAPI documentation (see {@link RouteDocs}); not used at runtime. */
    readonly openapi?: RouteDocs;
}

/** The parts of a request that schemas validate. */
export type SchemaPart = 'params' | 'query' | 'body';

/** Output type of an optional schema, or `Fallback` when absent. */
export type SchemaOutput<S, Fallback = undefined> = S extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<S> : Fallback;
/** Input type of an optional schema, or `Fallback` when absent. */
export type SchemaInput<S, Fallback = undefined> = S extends StandardSchemaV1 ? StandardSchemaV1.InferInput<S> : Fallback;

/**
 * Thrown internally when a request part fails validation; converted to a 400 response.
 */
export class SchemaValidationError extends Error {
    constructor(
        public readonly part: SchemaPart,
        public readonly issues: ReadonlyArray<StandardSchemaV1.Issue>
    ) {
        super(`Invalid request ${part}`);
        this.name = 'SchemaValidationError';
    }

    /** JSON 400 response: `{ message, part, issues: [{ message, path }] }`. */
    toResponse(): Response {
        return Response.json({
            message: this.message,
            part: this.part,
            issues: this.issues.map((issue) => ({
                message: issue.message,
                path: issue.path?.map((segment) =>
                    typeof segment === 'object' && segment !== null ? segment.key : segment
                ).map((key) => (typeof key === 'symbol' ? key.toString() : key))
            }))
        }, {status: 400});
    }
}

/**
 * Validate a value with a Standard Schema, throwing {@link SchemaValidationError} on failure.
 */
export const validateSchema = async <S extends StandardSchemaV1>(
    part: SchemaPart,
    schema: S,
    value: unknown
): Promise<StandardSchemaV1.InferOutput<S>> => {
    const result = await schema['~standard'].validate(value);
    if (result.issues) throw new SchemaValidationError(part, result.issues);
    return result.value as StandardSchemaV1.InferOutput<S>;
};

const appendEntry = (target: Record<string, unknown>, key: string, value: unknown) => {
    if (!(key in target)) {
        target[key] = value;
    } else if (Array.isArray(target[key])) {
        (target[key] as unknown[]).push(value);
    } else {
        target[key] = [target[key], value];
    }
};

/**
 * Query string as an object. Repeated keys become arrays.
 */
export const searchParamsToObject = (params: URLSearchParams): Record<string, string | string[]> => {
    const out: Record<string, unknown> = {};
    params.forEach((value, key) => appendEntry(out, key, value));
    return out as Record<string, string | string[]>;
};

/**
 * Form data as an object. Repeated keys become arrays; files stay `File`s.
 */
export const formDataToObject = (form: FormData): Record<string, FormDataEntryValue | FormDataEntryValue[]> => {
    const out: Record<string, unknown> = {};
    form.forEach((value, key) => appendEntry(out, key, value));
    return out as Record<string, FormDataEntryValue | FormDataEntryValue[]>;
};

/**
 * Read a request body based on its content type: JSON, form data (as an object), or text.
 * Empty bodies read as `undefined`.
 */
export const readRequestBody = async (request: Request): Promise<unknown> => {
    const contentType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();

    if (contentType === 'multipart/form-data' || contentType === 'application/x-www-form-urlencoded') {
        return formDataToObject(await request.formData());
    }

    const text = await request.text();
    if (text.length === 0) return undefined;

    if (contentType === 'application/json' || contentType.endsWith('+json')) {
        try {
            return JSON.parse(text);
        } catch {
            throw new SchemaValidationError('body', [{message: 'Malformed JSON body'}]);
        }
    }

    return text;
};
