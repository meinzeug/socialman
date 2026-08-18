export class OAuthProviderError extends Error {
  public readonly providerCode: string | null;
  public readonly retryable: boolean;
  public readonly reauthorizationRequired: boolean;
  public readonly retryAfter: Date | null;

  public constructor(
    message: string,
    options: {
      readonly providerCode?: string;
      readonly retryable?: boolean;
      readonly reauthorizationRequired?: boolean;
      readonly retryAfter?: Date;
    } = {},
  ) {
    super(message);
    this.name = "OAuthProviderError";
    this.providerCode = options.providerCode ?? null;
    this.retryable = options.retryable ?? false;
    this.reauthorizationRequired = options.reauthorizationRequired ?? false;
    this.retryAfter = options.retryAfter ?? null;
  }
}
