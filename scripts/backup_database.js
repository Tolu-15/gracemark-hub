const fs = require("fs");
const path = require("path");
const { createClient } = require("@supabase/supabase-js");
globalThis.WebSocket = require("ws");

function loadLocalEnv() {
  const out = {};
  try {
    fs.readFileSync(".env.local", "utf8").split(/\r?\n/).forEach((line) => {
      const i = line.indexOf("=");
      if (i > 0 && !line.trim().startsWith("#")) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    });
  } catch {}
  return out;
}

const local = loadLocalEnv();
const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || local.NEXT_PUBLIC_SUPABASE_URL || local.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || local.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const supabase = createClient(url, key, { auth: { persistSession: false } });
const INITIAL_PAGE_SIZE = Math.max(1, Number(process.env.BACKUP_PAGE_SIZE) || 100);
const MISSING_TABLE_CODES = new Set(["PGRST205", "42P01"]);
const EXCLUDE = new Set(["admin_otp_sessions"]);

const FALLBACK_TABLES = [
  "users", "students", "classes", "subjects", "academic_sessions", "academic_terms", "terms",
  "student_enrollments", "student_subject_enrollments", "teacher_assignments",
  "class_teacher_assignments", "subject_teacher_assignments", "attendance",
  "attendance_records", "attendance_summaries", "results", "result_snapshots", "published_snapshots", "cbt_exams",
  "cbt_submissions", "assessments", "assessment_submissions", "payment_invoices",
  "payment_records", "fee_structures", "portal_access_settings",
];

function isStatementTimeout(error) {
  const message = String(error?.message || error || "").toLowerCase();
  return error?.code === "57014" || message.includes("statement timeout") ||
    message.includes("canceling statement") || message.includes("query canceled") ||
    message.includes("query cancelled");
}

async function discoverTables() {
  try {
    const response = await fetch(url.replace(/\/$/, "") + "/rest/v1/", {
      headers: { apikey: key, Authorization: "Bearer " + key },
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const spec = await response.json();
    const names = Object.keys(spec.definitions || {});
    if (names.length) return names.filter((name) => !EXCLUDE.has(name)).sort();
  } catch (error) {
    console.warn("Table discovery failed, using fallback list:", error.message);
  }
  return FALLBACK_TABLES;
}

async function exportPages(table, ordered) {
  const rows = [];
  let offset = 0;
  let pageSize = INITIAL_PAGE_SIZE;

  while (true) {
    let query = supabase.from(table).select("*");
    if (ordered) query = query.order("id", { ascending: true });
    const { data, error } = await query.range(offset, offset + pageSize - 1);

    if (error) {
      if (ordered && error.code === "42703") {
        console.warn(table + " has no id column; using unordered pagination.");
        return exportPages(table, false);
      }
      if (isStatementTimeout(error) && pageSize > 1) {
        const nextPageSize = Math.max(1, Math.floor(pageSize / 2));
        console.warn(table + ": timed out at " + pageSize + " rows; retrying same page with " + nextPageSize + ".");
        pageSize = nextPageSize;
        continue;
      }
      throw error;
    }

    rows.push(...(data || []));
    offset += (data || []).length;
    if (!data || data.length < pageSize) break;
  }
  return rows;
}

async function exportTable(table) {
  return exportPages(table, true);
}

async function fullBackup() {
  const backupDir = process.env.BACKUP_DIR || path.join(__dirname, "backup");
  fs.mkdirSync(backupDir, { recursive: true });

  // Remove old output first so stale files cannot make a partial run look complete.
  for (const entry of fs.readdirSync(backupDir, { withFileTypes: true })) {
    if (entry.isFile() && (entry.name.endsWith(".json") || entry.name.endsWith(".tmp"))) {
      fs.unlinkSync(path.join(backupDir, entry.name));
    }
  }

  const tables = await discoverTables();
  console.log("Backing up " + tables.length + " tables into " + backupDir);

  const manifest = {
    created_at: new Date().toISOString(),
    complete: false,
    discovered_table_count: tables.length,
    exported_table_count: 0,
    tables: {},
    failed_tables: [],
    skipped_tables: [],
  };

  for (const table of tables) {
    try {
      const rows = await exportTable(table);
      const outputPath = path.join(backupDir, table + ".json");
      const tempPath = outputPath + ".tmp";
      fs.writeFileSync(tempPath, JSON.stringify(rows, null, 2));
      fs.renameSync(tempPath, outputPath);
      manifest.tables[table] = rows.length;
      manifest.exported_table_count += 1;
      console.log("Backed up " + table + " (" + rows.length + " rows)");
    } catch (error) {
      if (MISSING_TABLE_CODES.has(error.code)) {
        console.warn("Skipping " + table + ": table does not exist");
        manifest.skipped_tables.push(table);
      } else {
        console.error("FAILED " + table + ": " + (error.message || error));
        manifest.failed_tables.push({ table, error: error.message || String(error) });
      }
    }
  }

  manifest.complete = manifest.failed_tables.length === 0 && manifest.exported_table_count > 0;
  fs.writeFileSync(path.join(backupDir, "_manifest.json"), JSON.stringify(manifest, null, 2));

  if (!manifest.complete) {
    console.error("Backup incomplete. Exported " + manifest.exported_table_count + "/" + manifest.discovered_table_count + " tables.");
    process.exitCode = 1;
    return;
  }

  const totalRows = Object.values(manifest.tables).reduce((sum, count) => sum + count, 0);
  console.log("Backup completed successfully: " + manifest.exported_table_count + " tables, " + totalRows + " rows.");
}

fullBackup().catch((error) => {
  console.error("Fatal backup error:", error);
  process.exitCode = 1;
});
