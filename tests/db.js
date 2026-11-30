import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
export function database() {
  const engine = new DatabaseSync(':memory:');
  const migrations = new URL('../migrations/', import.meta.url);
  for (const name of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort())
    engine.exec(readFileSync(new URL(name, migrations), 'utf8'));
  function prepare(sql, values = []) {
    const q = engine.prepare(sql);
    return {
      bind: (...args) => prepare(sql, args),
      all: async () => ({ results: q.all(...values) }),
      first: async () => q.get(...values) || null,
      run: async () => ({ meta: { changes: q.run(...values).changes } }),
    };
  }
  return {
    prepare,
    async batch(statements) {
      engine.exec('BEGIN');
      try {
        for (const s of statements) await s.run();
        engine.exec('COMMIT');
      } catch (e) {
        engine.exec('ROLLBACK');
        throw e;
      }
    },
  };
}
