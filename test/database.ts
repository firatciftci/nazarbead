import process from "node:process";
import pg from "pg";
import { createPostgresStorage } from "../src/postgres.ts";

const server =
  process.env.NAZARBEAD_TEST_SERVER ??
  "postgres://postgres@localhost:5432/postgres";

export async function openTestDatabase() {
  const name = `nazarbead_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = new pg.Client(server);
  await admin.connect();
  await admin.query(`create database ${name}`);
  const zone =
    new Date().getUTCHours() < 12 ? "Etc/GMT+12" : "Pacific/Kiritimati";
  await admin.query(`alter database ${name} set timezone to '${zone}'`);
  const url = new URL(server);
  url.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: url.href, max: 4 });
  pool.on("error", () => {});
  const storage = createPostgresStorage(pool);
  await Promise.all([storage.migrate(), storage.migrate(), storage.migrate()]);

  return {
    pool,
    url: url.href,
    storage,
    async [Symbol.asyncDispose]() {
      await pool.end();
      await admin.query(`drop database ${name} with (force)`);
      await admin.end();
    },
  };
}
