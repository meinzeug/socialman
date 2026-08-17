import { resolve } from "node:path";

import { config as loadDotenv } from "dotenv";
import { defineConfig } from "prisma/config";

loadDotenv({ path: resolve(import.meta.dirname, "../../.env"), quiet: true });

const validationOnlyDatabaseUrl =
  "postgresql://socialman_owner:socialman_dev_owner_password@localhost:5432/socialman";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url:
      process.env["DATABASE_MIGRATION_URL"] ??
      process.env["DATABASE_URL"] ??
      validationOnlyDatabaseUrl,
  },
});
