import { defineConfig } from "prisma/config";

// Migrations run as the owner of the tables, which the applications need not be. `generate` needs no database.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: process.env.MIGRATE_DATABASE_URL || process.env.DATABASE_URL || "" },
});
