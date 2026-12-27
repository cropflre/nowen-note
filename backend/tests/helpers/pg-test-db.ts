/**
 * PostgreSQL test database helper.
 *
 * schema.sql may use psql's \ir directive so existing pilot databases can run
 * a prelude before the idempotent baseline. node-postgres does not understand
 * psql meta-commands, therefore tests inline the referenced baseline first.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const PG_URL = process.env.TEST_PG_DATABASE_URL;

export async function getPgPool() {
  if (!PG_URL) return null;
  const { Pool } = await import("pg");
  return new Pool({ connectionString: PG_URL });
}

function readPgSchema(schemaPath: string): string {
  const source = readFileSync(schemaPath, "utf-8").replace(/^\\set.*$/gm, "");
  return source.replace(/^\\ir\s+(.+)$/gm, (_line, relativePath: string) => {
    const clean = relativePath.trim().replace(/^['"]|['"]$/g, "");
    return readFileSync(join(dirname(schemaPath), clean), "utf-8");
  });
}

export async function initPgSchema(pool: import("pg").Pool) {
  const schemaPath = join(__dirname, "..", "..", "src", "db", "postgres", "schema.sql");
  // Run the same bootstrap conditions as psql, on the same connection as the DDL.
  const client = await pool.connect();
  try {
    const [prefix, conditional] = readPgSchema(schemaPath).split(/^\\gset$/m);
    if (!conditional) throw new Error("Missing schema bootstrap conditions");
    // The final SELECT supplies the variables that psql would store with \gset.
    const results = await client.query(prefix);
    const flags = (Array.isArray(results) ? results.at(-1) : results)?.rows[0];
    if (!flags) throw new Error("Missing schema bootstrap flags");
    const sql = conditional.replace(/^\\if :(\w+)\n([\s\S]*?)^\\endif$/gm, (_, key, body) => {
      if (typeof flags[key] !== "boolean") throw new Error(`Unknown schema condition: ${key}`);
      return flags[key] ? body : "";
    });
    await client.query(sql);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function cleanTable(pool: import("pg").Pool, table: string) {
  await pool.query(`DELETE FROM ${table}`);
}

export async function closePgPool(pool: import("pg").Pool) {
  await pool.end();
}

export const hasPg = !!PG_URL;
