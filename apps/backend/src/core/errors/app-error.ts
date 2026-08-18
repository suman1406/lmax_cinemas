/**
 * Domain error with a stable machine-readable code. The exception filter turns
 * these into the uniform error envelope; nothing else about internal state may
 * leak into an error body (PRD §5.4).
 */
export class AppError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/**
 * Cross-tenant misses and genuinely missing records are indistinguishable by
 * design: always 404, never 403 (backend spec §1.3.6).
 */
export class NotFoundError extends AppError {
  constructor(code = 'NOT_FOUND', message = 'Not found') {
    super(code, message, 404);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(code = 'SERVICE_UNAVAILABLE', message = 'Service unavailable') {
    super(code, message, 503);
  }
}
