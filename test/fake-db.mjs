// In-memory stand-in for @supabase/supabase-js, with the two constraints that matter here:
// profiles.email is unique, and files.user_id must name a profile.
export const db = { profiles: [], files: [], connectors: [], fail: new Set() };
let seq = 0;

export function resetDb() {
  db.profiles = []; db.files = []; db.connectors = []; db.fail.clear();
}

function query(table) {
  const filters = [];
  let op = "select", payload, options, limit;
  const match = (row) => filters.every(([k, v, many]) => (many ? v.includes(row[k]) : row[k] === v));
  const failed = (code, message) => ({ data: null, error: { code, message } });

  const run = () => {
    const rows = db[table];
    if (db.fail.has(`${table}.${op}`)) return failed("XX000", "boom");
    if (op === "insert") {
      const list = [payload].flat();
      for (const n of list) {
        if (table === "profiles" && rows.some((r) => r.id === n.id || (n.email && r.email === n.email))) return failed("23505", "duplicate key");
        if (table === "files" && !db.profiles.some((p) => p.id === n.user_id)) return failed("23503", "foreign key");
      }
      const made = list.map((n) => ({ id: `row${++seq}`, ...n }));
      rows.push(...made);
      return { data: made, error: null };
    }
    if (op === "delete") { db[table] = rows.filter((r) => !match(r)); return { data: null, error: null }; }
    if (op === "update") { rows.filter(match).forEach((r) => Object.assign(r, payload)); return { data: null, error: null }; }
    if (op === "upsert") {
      const keys = options.onConflict.split(",");
      for (const n of [payload].flat()) {
        const hit = rows.find((r) => keys.every((k) => r[k] === n[k]));
        if (hit) Object.assign(hit, n); else rows.push({ id: `row${++seq}`, ...n });
      }
      return { data: null, error: null };
    }
    const found = rows.filter(match);
    return { data: found.slice(0, limit), error: null, count: found.length };
  };
  const one = async () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; };

  const q = {
    select: () => q,
    eq: (k, v) => { filters.push([k, v]); return q; },
    in: (k, v) => { filters.push([k, v, true]); return q; },
    not: () => q,
    order: () => q,
    limit: (n) => { limit = n; return q; },
    insert: (p) => { op = "insert"; payload = p; return q; },
    delete: () => { op = "delete"; return q; },
    update: (p) => { op = "update"; payload = p; return q; },
    upsert: (p, o) => { op = "upsert"; payload = p; options = o; return q; },
    single: one,
    maybeSingle: one,
    then: (ok, no) => Promise.resolve(run()).then(ok, no),
  };
  return q;
}

export const createClient = () => ({ from: query });
