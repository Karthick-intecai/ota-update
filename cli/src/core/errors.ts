/** An error whose message is shown to the user as is (no stack trace); exit code 1. */
export class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliError';
  }
}
