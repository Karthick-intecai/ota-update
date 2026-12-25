/** A field-level problem in a request, for `validation_failed`. */
export interface FieldError {
  path: string;
  message: string;
}

export type ErrorBody = { error: { code: string; message: string; fields?: FieldError[] } };

/**
 * An error the API answers with as is: `status` and the Global Constraints body
 * `{ error: { code, message, fields? } }`, written by `ErrorFilter`.
 */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
    readonly fields?: FieldError[],
  ) {
    super(message);
    this.name = 'ApiError';
  }

  get body(): ErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.fields && { fields: this.fields }),
      },
    };
  }
}

export const unauthenticated = (message = 'Sign in first.') =>
  new ApiError('unauthenticated', 401, message);
export const forbidden = (message = 'You are not allowed to do this.') =>
  new ApiError('forbidden', 403, message);
export const notFound = (message = 'Not found.') => new ApiError('not_found', 404, message);
export const conflict = (message: string) => new ApiError('conflict', 409, message);
