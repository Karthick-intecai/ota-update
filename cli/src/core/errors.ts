/** An error whose message is shown to the user as is (no stack trace); exit code 1. */
export class CliError extends Error {
  /** The server's error code, when the error came from an API answer. */
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
    this.name = 'CliError';
  }
}
