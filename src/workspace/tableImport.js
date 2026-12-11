/*
 * Paste-a-table import: turns tables copied from an interview question into
 * CREATE TABLE + INSERT statements for the SQL Setup script.
 *
 * Understands:
 *   - LeetCode-style ASCII tables      +----+------+ / | id | name |
 *   - Markdown tables                  | id | name | / |----|------|
 *   - Tab-separated text (what you get copying an HTML table from a web page)
 *   - CSV (only when nothing else matched)
 *
 * A "Column Name | Type" table (LeetCode's schema block) sets the column types for
 * the table of the same name; otherwise types are inferred from the values.
 * Tables labelled "Output:" / "Expected" are skipped: they're the answer, not input.
 */

const NULL_TOKENS = new Set(["", "null", "NULL", "Null", "None", "none"]);

const RESERVED = new Set(
  (
    "all and any array as asc between both case cast check collate column constraint create cross " +
    "current_date current_time current_timestamp current_user default desc distinct do else end except " +
    "false fetch for foreign from full grant group having in inner intersect into is join leading left " +
    "like limit natural not null offset on only or order outer primary references right select " +
    "session_user some table then to trailing true union unique user using when where window with"
  ).split(" ")
);

/** Quote an identifier only when Postgres needs it (keeps `managerId` typable unquoted). */
export function ident(name) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !RESERVED.has(name.toLowerCase())
    ? name
    : `"${name.replace(/"/g, '""')}"`;
}

/* ---------------- splitting text into table blocks ---------------- */

const isBorder = (l) => /^\+[-+=]+\+?$/.test(l); // +----+-----+
const isMdSeparator = (l) => /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(l); // |---|:--:|
const isPipeRow = (l) => l.startsWith("|") && l.length > 1;
const splitPipe = (l) =>
  l
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

function labelFor(lines, start) {
  // Nearest non-empty line above the block, e.g. "Employee table:", "Table: Employee", "Output:"
  for (let i = start - 1; i >= Math.max(0, start - 3); i--) {
    const l = lines[i].trim();
    if (l) return l;
  }
  return "";
}

function nameFromLabel(label) {
  const clean = label.replace(/^(input|example\s*\d*)\s*:\s*/i, "").replace(/`/g, "").trim();
  let m = clean.match(/^table\s*:\s*([A-Za-z_][\w]*)/i);
  if (m) return m[1];
  m = clean.match(/^([A-Za-z_][\w]*)\s+table\s*:?$/i);
  if (m) return m[1];
  m = clean.match(/^([A-Za-z_][\w]*)\s*:$/);
  if (m) return m[1];
  return null;
}

const isOutputLabel = (label) => /^(output|expected|result|explanation)\b/i.test(label.trim());

function pipeBlocks(lines) {
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i].trim();
    if (!isPipeRow(l) && !isBorder(l)) {
      i++;
      continue;
    }
    const start = i;
    const rows = [];
    while (i < lines.length) {
      const t = lines[i].trim();
      if (isBorder(t) || isMdSeparator(t)) {
        i++;
      } else if (isPipeRow(t)) {
        rows.push(splitPipe(t));
        i++;
      } else {
        break;
      }
    }
    if (rows.length) blocks.push({ label: labelFor(lines, start), rows });
  }
  return blocks;
}

function tabBlocks(lines) {
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].includes("\t")) {
      i++;
      continue;
    }
    const start = i;
    const width = lines[i].split("\t").length;
    const rows = [];
    while (i < lines.length && lines[i].includes("\t") && lines[i].split("\t").length === width) {
      rows.push(lines[i].split("\t").map((c) => c.trim()));
      i++;
    }
    if (rows.length >= 2) blocks.push({ label: labelFor(lines, start), rows });
  }
  return blocks;
}

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function csvBlock(lines) {
  const rows = lines.filter((l) => l.trim()).map(parseCsvLine);
  if (rows.length < 2 || rows[0].length < 2) return [];
  if (!rows.every((r) => r.length === rows[0].length)) return [];
  return [{ label: "", rows }];
}

/* ---------------- types ---------------- */

const INT = /^-?(0|[1-9]\d*)$/;
const NUM = /^-?(0|[1-9]\d*)?(\.\d+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
const BOOL = /^(true|false)$/i;

function inferType(values) {
  const vals = values.filter((v) => !NULL_TOKENS.has(v));
  if (!vals.length) return "TEXT";
  if (vals.every((v) => INT.test(v))) {
    return vals.some((v) => Math.abs(Number(v)) > 2147483647) ? "BIGINT" : "INT";
  }
  if (vals.every((v) => NUM.test(v) && v !== "-" && v !== "")) return "NUMERIC";
  if (vals.every((v) => DATE.test(v))) return "DATE";
  if (vals.every((v) => TIMESTAMP.test(v))) return "TIMESTAMP";
  if (vals.every((v) => BOOL.test(v))) return "BOOLEAN";
  return "VARCHAR";
}

/** Map a LeetCode/MySQL type name to Postgres. */
function mapDeclaredType(t) {
  const s = t.trim().toLowerCase();
  if (/^(int|integer|mediumint)\b/.test(s)) return "INT";
  if (/^bigint\b/.test(s)) return "BIGINT";
  if (/^(smallint|tinyint)\b/.test(s)) return "SMALLINT";
  if (/^(decimal|numeric)/.test(s)) return s.toUpperCase().replace("DECIMAL", "NUMERIC");
  if (/^(float|double|real)/.test(s)) return "DOUBLE PRECISION";
  if (/^(bool|boolean)$/.test(s)) return "BOOLEAN";
  if (/^date$/.test(s)) return "DATE";
  if (/^(datetime|timestamp)/.test(s)) return "TIMESTAMP";
  if (/^time$/.test(s)) return "TIME";
  if (/^(varchar|char)\s*\(\d+\)$/.test(s)) return s.toUpperCase();
  return "VARCHAR"; // enum(...), text, varchar, anything else
}

function literal(value, type) {
  if (NULL_TOKENS.has(value)) return "NULL";
  if (/^(INT|BIGINT|SMALLINT|NUMERIC|DOUBLE)/.test(type) && NUM.test(value)) return value;
  if (type === "BOOLEAN" && BOOL.test(value)) return value.toUpperCase();
  return `'${value.replace(/'/g, "''")}'`;
}

/* ---------------- public API ---------------- */

/**
 * Find tables in pasted text.
 * Returns [{ name, columns: [{ name, type }], rows: [[...]] }]
 */
export function parseTables(text) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let blocks = pipeBlocks(lines);
  if (!blocks.length) blocks = tabBlocks(lines);
  if (!blocks.length) blocks = csvBlock(lines);

  const schemas = {}; // lower name → [{ name, type }]
  const data = []; // { name, header, rows }
  let unnamed = 0;

  for (const b of blocks) {
    if (isOutputLabel(b.label)) continue;
    const [header, ...rows] = b.rows;
    const name = nameFromLabel(b.label);
    const isSchema =
      header.length === 2 && /^column[\s_]*name$/i.test(header[0]) && /^type$/i.test(header[1]);
    if (isSchema) {
      if (name) schemas[name.toLowerCase()] = rows.map(([n, t]) => ({ name: n, type: mapDeclaredType(t || "") }));
      continue;
    }
    const finalName = name || `table${++unnamed}`;
    // Keep only the first example of each table (questions often repeat them per example)
    if (data.some((d) => d.name.toLowerCase() === finalName.toLowerCase())) continue;
    const width = header.length;
    data.push({ name: finalName, header, rows: rows.filter((r) => r.length === width) });
  }

  const tables = data.map(({ name, header, rows }) => {
    const declared = schemas[name.toLowerCase()];
    const columns = header.map((col, i) => {
      const d = declared && declared.find((c) => c.name.toLowerCase() === col.toLowerCase());
      return { name: col, type: d ? d.type : inferType(rows.map((r) => r[i])) };
    });
    return { name, columns, rows };
  });

  // Schema blocks with no example data still become (empty) tables
  for (const [lower, columns] of Object.entries(schemas)) {
    if (!tables.some((t) => t.name.toLowerCase() === lower)) {
      const label = blocks.map((b) => nameFromLabel(b.label)).find((n) => n && n.toLowerCase() === lower);
      tables.push({ name: label || lower, columns, rows: [] });
    }
  }
  return tables;
}

/** CREATE TABLE + INSERT statements for parsed tables. */
export function tablesToSql(tables) {
  return tables
    .map((t) => {
      const cols = t.columns.map((c) => `  ${ident(c.name)} ${c.type}`).join(",\n");
      let sql = `CREATE TABLE ${ident(t.name)} (\n${cols}\n);`;
      if (t.rows.length) {
        const values = t.rows
          .map((r) => `  (${r.map((v, i) => literal(v, t.columns[i].type)).join(", ")})`)
          .join(",\n");
        sql += `\nINSERT INTO ${ident(t.name)} VALUES\n${values};`;
      }
      return sql;
    })
    .join("\n\n");
}

/** Plain text of the saved question HTML, with any HTML tables rewritten as pipe tables. */
export function questionText(html) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  doc.querySelectorAll("table").forEach((table) => {
    const rows = [...table.querySelectorAll("tr")].map(
      (tr) => `| ${[...tr.children].map((c) => c.textContent.trim().replace(/\|/g, "/")).join(" | ")} |`
    );
    const pre = doc.createElement("pre");
    pre.textContent = `\n${rows.join("\n")}\n`;
    table.replaceWith(pre);
  });
  // Turn block elements into line breaks so labels like "Employee table:" stay on their own line
  doc.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
  doc.querySelectorAll("p, div, li, pre, h1, h2, h3, h4, blockquote").forEach((el) => {
    el.prepend("\n");
    el.append("\n");
  });
  return doc.body.textContent;
}
