// Lets plain `node` run the lib/*.ts files directly (extensionless imports, @/ alias).
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
const root = pathToFileURL(path.resolve(import.meta.dirname, "..") + "/").href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith("@/")) spec = new URL(spec.slice(2), root).href;
    try { return next(spec, ctx); } catch (e) {
      if ((spec.startsWith(".") || spec.startsWith("file:")) && !/\.[mc]?[jt]s$/.test(spec)) return next(spec + ".ts", ctx);
      throw e;
    }
  },
});
