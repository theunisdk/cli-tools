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
