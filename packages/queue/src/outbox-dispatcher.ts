export interface ClaimedOutboxEvent {
  readonly id: string;
  readonly name: string;
  readonly attemptCount: number;
}

export interface OutboxRepository {
  claimBatch(
    workerId: string,
    batchSize: number,
    claimTtlMs: number,
  ): Promise<readonly ClaimedOutboxEvent[]>;
  markPublished(eventId: string, workerId: string): Promise<void>;
  markFailed(
    eventId: string,
    workerId: string,
    availableAt: Date,
    safeError: string,
  ): Promise<void>;
  markDeadLetter(
    eventId: string,
    workerId: string,
    safeError: string,
  ): Promise<void>;
}

export interface OutboxPublisher {
  publish(event: ClaimedOutboxEvent): Promise<void>;
}

export interface DispatchResult {
  readonly claimed: number;
  readonly published: number;
  readonly failed: number;
  readonly deadLettered: number;
}

export interface OutboxDispatcherOptions {
  readonly repository: OutboxRepository;
  readonly publisher: OutboxPublisher;
  readonly workerId: string;
  readonly batchSize: number;
  readonly claimTtlMs: number;
  readonly maxAttempts: number;
  readonly now?: () => Date;
}

export class OutboxDispatcher {
  private readonly now: () => Date;

  public constructor(private readonly options: OutboxDispatcherOptions) {
    this.now = options.now ?? (() => new Date());
  }

  public async dispatchOnce(signal: AbortSignal): Promise<DispatchResult> {
    if (signal.aborted) {
      return { claimed: 0, published: 0, failed: 0, deadLettered: 0 };
    }
    const events = await this.options.repository.claimBatch(
      this.options.workerId,
      this.options.batchSize,
      this.options.claimTtlMs,
    );
    let published = 0;
    let failed = 0;
    let deadLettered = 0;

    for (const event of events) {
      try {
        await this.options.publisher.publish(event);
        await this.options.repository.markPublished(
          event.id,
          this.options.workerId,
        );
        published += 1;
      } catch {
        if (event.attemptCount >= this.options.maxAttempts) {
          await this.options.repository.markDeadLetter(
            event.id,
            this.options.workerId,
            "Queue publication attempts exhausted",
          );
          deadLettered += 1;
          continue;
        }
        const delayMs = Math.min(
          60_000,
          1_000 * 2 ** Math.max(0, Math.min(event.attemptCount - 1, 6)),
        );
        await this.options.repository.markFailed(
          event.id,
          this.options.workerId,
          new Date(this.now().getTime() + delayMs),
          "Queue publication failed",
        );
        failed += 1;
      }
    }

    return { claimed: events.length, published, failed, deadLettered };
  }
}
