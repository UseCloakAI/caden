// Lets node load Worker modules that import Cloudflare built-ins (tests only).
import { register } from "node:module";
register(
  "data:text/javascript," +
    encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith("cloudflare:")) return { url: "data:text/javascript,export const connect = () => { throw new Error('no sockets in tests'); };", shortCircuit: true };
  return next(s, c);
}`),
);
