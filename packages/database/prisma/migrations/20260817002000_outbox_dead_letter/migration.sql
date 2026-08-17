-- Terminal state for events that exhausted bounded queue-publication attempts.
ALTER TYPE "OutboxStatus" ADD VALUE 'DEAD_LETTER';
