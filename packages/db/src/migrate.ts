import fs from 'node:fs';
import path from 'node:path';
import { DB } from './db';

export function migrate(db: DB, migrationsDir: string): void {
  db.exec(`CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`);
  const applied = new Set(db.prepare('SELECT name FROM _migrations').all().map((r: any) => r.name as string));
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    db.exec(sql);
    db.prepare('INSERT INTO _migrations(name, applied_at) VALUES (?, ?)').run(file, new Date().toISOString());
  }
}
