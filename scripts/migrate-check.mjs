#!/usr/bin/env node
/**
 * Report which EmDash migrations production has not applied, and what they
 * would do to the live schema.
 *
 * `emdash migrate --check` cannot serve this project: it requires
 * CLOUDFLARE_API_TOKEN and speaks only the D1 REST API, so it ignores
 * --database and cannot be pointed at a local copy. This script reads the
 * same bookkeeping table through `wrangler d1 execute --remote`, which uses
 * the OAuth credentials `wrangler login` already stored.
 *
 * Usage:
 *   pnpm migrate:check                   pending vs applied on production
 *   pnpm migrate:check --local <db>      also diff production's schema
 *                                        against a local database that has
 *                                        the pending migrations applied
 *   pnpm migrate:check --database <name> D1 database (default sterett-site)
 *
 * Exit codes: 0 up to date, 1 pending migrations, 2 destructive schema change.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const wrangler = join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const manifestPath = join(root, ".emdash", "migrations.json");

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
	const index = argv.indexOf(name);
	return index === -1 ? fallback : argv[index + 1];
};
const database = flag("--database", "sterett-site");
const localPath = flag("--local", null);

function remoteQuery(sql) {
	const result = spawnSync(
		process.execPath,
		[wrangler, "d1", "execute", database, "--remote", "--json", "--command", sql],
		{ cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
	);
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error("wrangler d1 execute failed (exit " + result.status + ")\n" + (result.stderr || result.stdout || "").trim());
	}
	const start = result.stdout.indexOf("[");
	if (start === -1) throw new Error("wrangler returned no JSON: " + result.stdout.trim().slice(0, 400));
	const parsed = JSON.parse(result.stdout.slice(start));
	return parsed[0].results;
}

if (!existsSync(manifestPath)) {
	console.error("No migration manifest at " + manifestPath + ". Start the dev server once to generate it.");
	process.exit(2);
}
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const declared = manifest.migrationSet.names;

const applied = remoteQuery("SELECT name FROM _emdash_migrations ORDER BY name").map((row) => row.name);
const pending = declared.filter((name) => !applied.includes(name));
const unknown = applied.filter((name) => !declared.includes(name));

console.log("emdash " + manifest.emdashVersion + " on " + database);
console.log("  applied " + applied.length + " of " + declared.length + " declared migrations");
if (applied.length > 0) console.log("  last applied: " + applied[applied.length - 1]);

if (unknown.length > 0) {
	console.log("\nUnknown migrations recorded in production (not in this manifest):");
	for (const name of unknown) console.log("  " + name);
	console.log("  Deploying this manifest would not remove them; inspect before applying.");
}

if (pending.length === 0) {
	console.log("\nUp to date: nothing pending.");
	process.exit(unknown.length > 0 ? 1 : 0);
}

console.log("\nPending (" + pending.length + "):");
for (const name of pending) console.log("  " + name);

let destructive = false;
if (localPath) {
	const local = resolve(root, localPath);
	if (!existsSync(local)) {
		console.error("\nNo local database at " + local + ".");
		process.exit(2);
	}
	// Cloudflare's internal tables and the FTS5 shadow tables are created by
	// the platform, not by migrations, so they differ between any two instances.
	// Cloudflare creates its own tables, indexes and media-usage triggers per
	// instance, and their names embed per-instance ids, so they differ between
	// any two databases even when the schema is identical. FTS5 shadow tables
	// are likewise owned by SQLite rather than by a migration.
	const platformNoise = (name) =>
		name.startsWith("_cf_") ||
		name.startsWith("idx_cf_") ||
		name.startsWith("emdash_mu_") ||
		/_(data|idx|content|docsize|config)$/.test(name);
	const objects = (rows) =>
		new Set(rows.map((row) => row.type + "|" + row.name).filter((key) => !platformNoise(key.split("|")[1])));
	const columns = (rows) =>
		new Set(rows.map((row) => row.tbl + "." + row.col + " " + row.type + " notnull=" + row.nn + " default=" + (row.dflt ?? "-")));

	const remoteObjects = objects(remoteQuery("SELECT type, name FROM sqlite_master WHERE sql IS NOT NULL"));
	const remoteColumns = columns(remoteQuery(
		"SELECT m.name AS tbl, p.name AS col, p.type AS type, p.[notnull] AS nn, p.dflt_value AS dflt " +
			"FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type = 'table' AND m.name NOT LIKE '_cf_%'",
	));

	const db = new DatabaseSync(local, { readOnly: true });
	const localObjects = objects(db.prepare("SELECT type, name FROM sqlite_master WHERE sql IS NOT NULL").all());
	const localColumns = columns(db.prepare(
		"SELECT m.name AS tbl, p.name AS col, p.type AS type, p.[notnull] AS nn, p.dflt_value AS dflt " +
			"FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type = 'table' AND m.name NOT LIKE '_cf_%'",
	).all());
	db.close();

	const added = [...localObjects].filter((key) => !remoteObjects.has(key)).sort();
	const removed = [...remoteObjects].filter((key) => !localObjects.has(key)).sort();
	const addedColumns = [...localColumns].filter((key) => !remoteColumns.has(key)).sort();
	const removedColumns = [...remoteColumns].filter((key) => !localColumns.has(key)).sort();

	console.log("\nSchema change, production -> after these migrations:");
	if (added.length === 0 && addedColumns.length === 0) console.log("  nothing added");
	for (const key of added) console.log("  + " + key);
	for (const key of addedColumns) console.log("  + column " + key);
	if (removed.length === 0 && removedColumns.length === 0) {
		console.log("  nothing dropped");
	} else {
		destructive = true;
		for (const key of removed) console.log("  - " + key);
		for (const key of removedColumns) console.log("  - column " + key);
	}
}

if (destructive) {
	console.log("\nThis would drop objects that exist in production. Stop and review.");
	process.exit(2);
}
process.exit(1);
