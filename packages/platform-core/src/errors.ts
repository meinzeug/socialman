import {
  DomainError,
  type DomainErrorOptions,
  type ErrorCategory,
} from "@social-man/shared";

export interface PlatformErrorOptions extends DomainErrorOptions {
  readonly providerCode?: string;
  readonly providerRequestId?: string;
}

export class PlatformError extends DomainError {
  public readonly providerCode: string | undefined;
  public readonly providerRequestId: string | undefined;

  public constructor(
    category: ErrorCategory,
    message: string,
    options: PlatformErrorOptions = {},
  ) {
    super(category, message, options);
    this.name = "PlatformError";
    this.providerCode = options.providerCode;
    this.providerRequestId = options.providerRequestId;
  }
}
