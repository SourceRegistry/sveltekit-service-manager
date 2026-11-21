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

/**
 * Schemas validating the parts of a request before a route handler runs.
 */
export interface RouteSchemas {
    /** Validates route params (after matching). */
    readonly params?: StandardSchemaV1;
    /** Validates the query string, as an object (repeated keys become arrays). */
    readonly query?: StandardSchemaV1;
    /** Validates the request body: parsed JSON, form data as an object, or text. */
    readonly body?: StandardSchemaV1;
}

/** Output type of an optional schema, or `Fallback` when absent. */
export type SchemaOutput<S, Fallback = undefined> = S extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<S> : Fallback;
/** Input type of an optional schema, or `Fallback` when absent. */
export type SchemaInput<S, Fallback = undefined> = S extends StandardSchemaV1 ? StandardSchemaV1.InferInput<S> : Fallback;

/**
 * Thrown internally when a request part fails validation; converted to a 400 response.
 */
export class SchemaValidationError extends Error {
    constructor(
        public readonly part: keyof RouteSchemas,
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
    part: keyof RouteSchemas,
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
