import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import * as schema from "./schema.js";

export interface DbConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

export async function createDb(config: DbConfig) {
  const pool = mysql.createPool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    connectionLimit: 10,
    enableKeepAlive: true,
    keepAliveInitialDelay: 30_000,
    waitForConnections: true,
  });

  // Drizzle serializes timestamps as UTC (toISOString). Align the MySQL session
  // timezone to UTC so the server stores the correct instant instead of
  // interpreting the UTC string as local time (which added the local offset).
  // Raw reads now return UTC; convert to local time at the display boundary.
  pool.pool.on("connection", (conn) => {
    conn.query("SET time_zone = '+00:00'", (err) => {
      if (err) {
        console.error("[db] failed to set session time_zone:", err.message);
      }
    });
  });

  const db = drizzle(pool, { schema, mode: "default" });
  return db;
}

export type Database = ReturnType<typeof createDb> extends Promise<infer T> ? T : never;
