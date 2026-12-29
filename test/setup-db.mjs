// Like setup.mjs, but keeps the real src/lib/supabase.ts and fakes the database underneath it.
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";

const root = new URL("../", import.meta.url);
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://db.test", SUPABASE_SERVICE_ROLE_KEY: "test" });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@supabase/supabase-js") return next(new URL("test/fake-db.mjs", root).href, context);
    if (specifier.startsWith("@/")) return next(new URL(`src/${specifier.slice(2)}.ts`, root).href, context);
    if (specifier.startsWith(".") && context.parentURL) {
      const ts = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(ts)) return next(ts.href, context);
    }
    return next(specifier, context);
  },
});
