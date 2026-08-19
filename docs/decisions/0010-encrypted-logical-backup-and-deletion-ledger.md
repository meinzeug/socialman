# ADR 0010: Encrypted logical backup and external deletion ledger

- Status: accepted
- Date: 2026-08-19

## Problem

Managed point-in-time recovery alone couples disaster recovery to one provider. Backups
also conflict with delayed physical deletion: restoring an older snapshot can resurrect
a workspace that was deleted later.

## Options

1. rely only on managed snapshots;
2. store unencrypted portable dumps;
3. use encrypted portable dumps plus a separately exported deletion-receipt ledger.

## Decision

Use PostgreSQL custom-format logical dumps authenticated with AES-256-GCM, retain a
non-secret integrity manifest, and export the hashed global deletion-receipt ledger to
independent immutable storage. Restore only into a new isolated database and replay the
newest receipt ledger before the database can serve traffic.

## Consequences

The system gains provider-independent and testable recovery while preserving erasure
decisions across older backups. Operations must retain encryption-key versions for the
artifact lifetime, schedule frequent receipt exports and protect the global ledger as
sensitive operational metadata. Large installations will also need physical/PITR
recovery because logical restore time grows with database size.
