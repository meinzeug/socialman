export const ERROR_CATEGORIES = [
  "AUTH_ERROR",
  "TOKEN_EXPIRED",
  "RATE_LIMIT",
  "PERMISSION_ERROR",
  "PLATFORM_ERROR",
  "VALIDATION_ERROR",
  "MEDIA_ERROR",
  "NETWORK_ERROR",
  "OUTCOME_UNKNOWN",
  "UNKNOWN_ERROR",
] as const;

export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];

export type SafeErrorDetail = boolean | number | string | null;

export interface DomainErrorOptions {
  readonly cause?: unknown;
  readonly details?: Readonly<Record<string, SafeErrorDetail>>;
  readonly retryAfter?: Date;
  readonly retryable?: boolean;
}

export class DomainError extends Error {
  public readonly category: ErrorCategory;
  public readonly details: Readonly<Record<string, SafeErrorDetail>>;
  public readonly retryAfter: Date | undefined;
  public readonly retryable: boolean;

  public constructor(
    category: ErrorCategory,
    message: string,
    options: DomainErrorOptions = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "DomainError";
    this.category = category;
    this.details = options.details ?? {};
    this.retryAfter = options.retryAfter;
    this.retryable = options.retryable ?? false;
  }
}

export interface PublicError {
  readonly code: ErrorCategory;
  readonly message: string;
  readonly requestId: string;
  readonly retryable: boolean;
}

export function toPublicError(
  error: DomainError,
  requestId: string,
): PublicError {
  return {
    code: error.category,
    message: error.message,
    requestId,
    retryable: error.retryable,
  };
}
