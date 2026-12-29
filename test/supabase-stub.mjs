export const db = { writes: [], profiles: [] };
const query = () => {
  let email;
  const q = {
    select: () => q,
    eq: (column, value) => { if (column === "email") email = value; return q; },
    maybeSingle: async () => ({ data: db.profiles.find((p) => p.email === email) ?? null, error: null }),
    update: (values) => { db.writes.push(["update", values]); return q; },
    insert: async (values) => { db.writes.push(["insert", values]); return { error: null }; },
    then: (done) => done({ data: [], error: null }),
  };
  return q;
};
export const hasSupabase = () => true;
export const supabaseAdmin = () => ({ from: () => query() });
export const ensureProfile = async () => {};
