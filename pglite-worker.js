/*
 * Workspace SQL runner: real Postgres (PGlite, Postgres compiled to WebAssembly)
 * running inside this visitor's browser. Nothing is sent to a server.
 *
 * Every run starts from a clean database: wipe → run the Setup script → run the Query.
 * That keeps results reproducible, and a stray DELETE can't ruin the practice data.
 *
 * Loaded as a module worker (new Worker(url, { type: "module" })).
 */
import { PGlite } from "https://cdn.jsdelivr.net/npm/@electric-sql/pglite@0.6.3/dist/index.js";

const MAX_ROWS = 1000; // rows sent back per result set (the count is still exact)

// Hand dates/times back as Postgres prints them, not as JS Dates shifted by the local timezone
const asText = (x) => x;
const parsers = { 1082: asText, 1083: asText, 1114: asText, 1184: asText, 1186: asText, 1266: asText };

let db;
const ready = (async () => {
  db = await PGlite.create({ parsers });
  const { rows } = await db.query("SELECT current_setting('server_version') AS v");
  postMessage({ type: "ready", version: rows[0].v });
})().catch((err) => {
  postMessage({ type: "load-error", text: String((err && err.message) || err) });
  throw err;
});

function errorInfo(err) {
  return {
    message: String((err && err.message) || err),
    detail: err && err.detail,
    hint: err && err.hint,
    position: err && err.position ? Number(err.position) : null,
  };
}

async function resetDatabase() {
  // Drop every user schema (not just public) so nothing leaks between runs
  const { rows } = await db.query(
    `SELECT nspname FROM pg_namespace
     WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema'`
  );
  const drops = rows.map((r) => `DROP SCHEMA "${r.nspname.replace(/"/g, '""')}" CASCADE;`).join("\n");
  await db.exec(`${drops}\nCREATE SCHEMA public;`);
}

async function readSchema() {
  const { rows } = await db.query(
    `SELECT table_name, column_name, data_type
     FROM information_schema.columns
     WHERE table_schema = 'public'
     ORDER BY table_name, ordinal_position`
  );
  const tables = [];
  for (const r of rows) {
    let t = tables[tables.length - 1];
    if (!t || t.name !== r.table_name) {
      t = { name: r.table_name, columns: [] };
      tables.push(t);
    }
    t.columns.push({ name: r.column_name, type: r.data_type });
  }
  return tables;
}

const pack = (results) =>
  results.map((r) => ({
    fields: r.fields.map((f) => f.name),
    rows: r.rows.slice(0, MAX_ROWS),
    rowCount: r.rows.length,
    affectedRows: r.affectedRows,
  }));

// Handle one run at a time: a run awaits between steps, and two interleaved runs
// would wipe each other's tables.
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(() => handleRun(data));
};

async function handleRun({ id, setup, query }) {
  try {
    await ready;
  } catch {
    return;
  }

  const reply = (msg) => postMessage({ type: "result", id, ...msg });

  try {
    await resetDatabase();
  } catch (err) {
    reply({ error: { ...errorInfo(err), phase: "reset" } });
    return;
  }

  if (setup && setup.trim()) {
    try {
      await db.exec(setup);
    } catch (err) {
      reply({ schema: await readSchema().catch(() => []), error: { ...errorInfo(err), phase: "setup" } });
      return;
    }
  }

  if (!query || !query.trim()) {
    reply({ schema: await readSchema().catch(() => []), results: [], ms: 0 });
    return;
  }

  const t0 = performance.now();
  try {
    const results = await db.exec(query, { rowMode: "array" });
    const ms = Math.round(performance.now() - t0);
    // Read the schema afterwards so tables the query itself creates show up too
    reply({ schema: await readSchema().catch(() => []), results: pack(results), ms });
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    reply({ schema: await readSchema().catch(() => []), error: { ...errorInfo(err), phase: "query" }, ms });
  }
}
