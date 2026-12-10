// Validación FORMAL del contrato contra el esquema oficial de OpenAPI 3.1 (y resolución de todas las $ref).
import { Validator } from "@seriousme/openapi-schema-validator";
const ruta = process.argv[2] ?? "../openapi-v1.yaml";
const v = new Validator();
const r = await v.validate(new URL(ruta, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
console.log(`versión: ${v.version}; válido: ${r.valid}`);
if (!r.valid) { console.error(JSON.stringify(r.errors, null, 2)); process.exit(1); }
const n = Object.values(v.specification.paths).reduce((s, p) => s + Object.keys(p).filter((k) => /^(get|post|put|patch|delete|head)$/.test(k)).length, 0);
console.log(`operaciones: ${n}`);
// Toda $ref interna debe resolver (el esquema oficial no lo comprueba).
const rotas = [];
const resolver = (ref) => ref.slice(2).split("/").reduce((o, k) => (o == null ? o : o[k]), v.specification);
(function recorrer(o) {
  if (Array.isArray(o)) return o.forEach(recorrer);
  if (o && typeof o === "object") for (const [k, x] of Object.entries(o)) { if (k === "$ref" && typeof x === "string" && resolver(x) === undefined) rotas.push(x); else recorrer(x); }
})(v.specification);
if (rotas.length) { console.error(`$ref sin resolver: ${[...new Set(rotas)].join(", ")}`); process.exit(1); }
console.log("todas las $ref resuelven");
