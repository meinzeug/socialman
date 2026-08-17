import "dotenv/config";

import { defineConfig } from "prisma/config";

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
