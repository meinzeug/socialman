import "dotenv/config";

import { defineConfig } from "prisma/config";

const validationOnlyDatabaseUrl =
  "postgresql://socialman:socialman_dev_password@localhost:5432/socialman";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: process.env["DATABASE_URL"] ?? validationOnlyDatabaseUrl,
  },
});
