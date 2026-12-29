// Lets `node --test` load the route files: maps "@/..." to src/ and swaps Supabase for an in-memory stub.
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";

const root = new URL("../", import.meta.url);
registerHooks({
  resolve(specifier, context, next) {
    if (/^next\/[a-z]+$/.test(specifier)) return next(`${specifier}.js`, context);
    if (specifier === "@/lib/supabase") return next(new URL("test/supabase-stub.mjs", root).href, context);
    if (specifier.startsWith("@/")) return next(new URL(`src/${specifier.slice(2)}.ts`, root).href, context);
    if (specifier.startsWith(".") && context.parentURL) {
      const ts = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(ts)) return next(ts.href, context);
    }
    return next(specifier, context);
  },
});
