import type { PipeTransform } from '@nestjs/common';
import * as z from 'zod';
import { ApiError, type FieldError } from './api-error';

/**
 * Validates a request body or query with a zod schema (spec 5.9): unknown keys are rejected, and
 * any problem is `422 validation_failed` with one entry in `fields` per problem. A top-level
 * object schema is made strict here; nested objects should be `z.strictObject`.
 */
export class ZodPipe<S extends z.ZodType> implements PipeTransform<unknown, z.output<S>> {
  /** The schema requests are checked against; also read by the OpenAPI document. */
  readonly schema: z.ZodType;

  constructor(schema: S) {
    this.schema = schema instanceof z.ZodObject ? schema.strict() : schema;
  }

  transform(value: unknown): z.output<S> {
    const parsed = this.schema.safeParse(value ?? {});
    if (parsed.success) return parsed.data as z.output<S>;
    throw new ApiError(
      'validation_failed',
      422,
      'The request is not valid.',
      toFields(parsed.error),
    );
  }
}

function toFields(error: z.ZodError): FieldError[] {
  return error.issues.flatMap((issue) => {
    const path = issue.path.map(String);
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map((key) => ({
        path: [...path, key].join('.'),
        message: 'Unknown field',
      }));
    }
    return [{ path: path.join('.'), message: issue.message }];
  });
}
