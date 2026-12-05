export class PlayCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlayCliError';
  }
}

export function describeError(err: unknown): string {
  if (err instanceof Error) {
    const anyErr = err as Error & { response?: { data?: unknown }; code?: unknown };
    const data = anyErr.response?.data as { error?: { message?: string; status?: string } } | undefined;
    if (data?.error?.message) {
      const status = data.error.status ? ` [${data.error.status}]` : '';
      return `${data.error.message}${status}`;
    }
    return err.message;
  }
  return String(err);
}
