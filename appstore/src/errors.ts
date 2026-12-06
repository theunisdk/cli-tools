export class AscCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AscCliError';
  }
}

export interface AscErrorItem {
  status?: string;
  code?: string;
  title?: string;
  detail?: string;
}

/** A non-2xx answer from App Store Connect, with the errors[] of its JSON:API error body. */
export class AscApiError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
    readonly errors: AscErrorItem[],
  ) {
    super(`${method} ${path} -> HTTP ${status}: ${formatErrors(status, errors)}`);
    this.name = 'AscApiError';
  }

  hasCode(code: string): boolean {
    return this.errors.some((e) => e.code === code);
  }
}

function formatErrors(status: number, errors: AscErrorItem[]): string {
  if (errors.length === 0) return `no error body (HTTP ${status})`;
  return errors.map((e) => `${e.detail ?? e.title ?? 'error'}${e.code ? ` [${e.code}]` : ''}`).join('; ');
}

export function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Whether a write took effect, as far as App Store Connect's answer to it shows. */
export type WriteOutcome = 'applied' | 'not applied' | 'unknown';

/** A write App Store Connect answered, whose result the CLI could not read or use. Same name and message as an AscCliError. */
export class AscUnreadResultError extends AscCliError {
  readonly #outcome: WriteOutcome;

  constructor(message: string, outcome: WriteOutcome) {
    super(message);
    this.#outcome = outcome;
  }

  get outcome(): WriteOutcome {
    return this.#outcome;
  }
}

export function outcomeOfStatus(status: number): WriteOutcome {
  if (status >= 200 && status < 300) return 'applied';
  if (status >= 400 && status < 500) return 'not applied';
  return 'unknown';
}

/** What a failed write did: applied but unread (2xx), refused (4xx), or unknown (5xx, no answer, anything else). */
export function writeOutcome(err: unknown): WriteOutcome {
  if (err instanceof AscUnreadResultError) return err.outcome;
  if (err instanceof AscApiError) return outcomeOfStatus(err.status);
  return 'unknown';
}
