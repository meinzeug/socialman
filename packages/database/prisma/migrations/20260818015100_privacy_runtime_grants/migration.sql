-- Runtime permissions are explicit so privacy operations remain available even
-- when the migration runner is not the role configured by ALTER DEFAULT PRIVILEGES.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socialman_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE
      ON "workspace_retention_policies", "privacy_exports", "workspace_deletion_requests"
      TO socialman_app;
    GRANT USAGE ON TYPE "PrivacyExportStatus", "WorkspaceDeletionStatus"
      TO socialman_app;
    REVOKE ALL ON "privacy_deletion_receipts" FROM socialman_app;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socialman_worker') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE
      ON "workspace_retention_policies", "privacy_exports", "workspace_deletion_requests"
      TO socialman_worker;
    GRANT SELECT, INSERT ON "privacy_deletion_receipts" TO socialman_worker;
    GRANT USAGE ON TYPE "PrivacyExportStatus", "WorkspaceDeletionStatus"
      TO socialman_worker;
  END IF;
END $$;
