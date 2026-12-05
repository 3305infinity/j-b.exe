import "dotenv/config";
import { defineConfig } from "prisma/config";

/**
 * Prisma 7 reads the migration connection URL from here rather than from
 * schema.prisma. At runtime the client gets a driver adapter instead — see
 * src/server/db.ts.
 *
 * The empty fallback keeps `prisma validate` and `prisma generate` working
 * without a database, which is the state this repo ships in. Commands that
 * actually touch Postgres (`migrate dev`, `db push`) will fail loudly if
 * DATABASE_URL is unset, which is the correct behaviour.
 */
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: process.env.DATABASE_URL ?? "",
  },
});
