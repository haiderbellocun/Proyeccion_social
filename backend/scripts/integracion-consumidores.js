// Genera y valida la lista de consumidores autorizados de la API de integración (contenido del secreto montado como archivo).
// No contiene secretos: solo identidades (correo y `sub` = uniqueId de cada cuenta de servicio). Se valida con el MISMO validador que usa
// la API al arrancar, de modo que un error se detecta antes de desplegar.
//
//   node scripts/integracion-consumidores.js \
//     --lector=proysocial-datos-lector@it-fab-contenido-edu-3.iam.gserviceaccount.com:123456789012345678901 \
//     [--proceso=etl-datos=sa-etl@proyecto.iam.gserviceaccount.com:109876543210987654321] \
//     [--salida=consumidores-piloto.json]
//
// --lector   cuenta lectora que SUPLANTAN las personas del grupo de Datos (acceso por grupo vía IAM, sin registrar a cada persona).
// --proceso  cuenta de servicio de un proceso automático (repetible): id=correo:uniqueId.
// uniqueId:  gcloud iam service-accounts describe <correo> --format="value(uniqueId)"  (es el `sub` de sus ID tokens).
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { PERMISO_LECTURA_COMPLETA, validarConsumidores } from "../src/integraciones/config.js";

const EMISORES_GOOGLE = ["https://accounts.google.com", "accounts.google.com"];
const SA_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/;
const UNIQUE_ID_RE = /^\d{15,25}$/;

/** «correo:uniqueId» → { correo, sujeto }. Exige cuentas de servicio de Google y uniqueId numérico (rechaza marcadores sin reemplazar). */
export function leerIdentidad(valor, nombre) {
  const i = String(valor ?? "").lastIndexOf(":");
  const correo = String(valor ?? "").slice(0, i).trim().toLowerCase();
  const sujeto = String(valor ?? "").slice(i + 1).trim();
  if (i < 0 || !SA_RE.test(correo)) throw new Error(`${nombre}: se espera <cuenta>@<proyecto>.iam.gserviceaccount.com:<uniqueId>.`);
  if (!UNIQUE_ID_RE.test(sujeto)) throw new Error(`${nombre}: uniqueId inválido (número de 15 a 25 dígitos; use gcloud iam service-accounts describe).`);
  return { correo, sujeto };
}

export function generarConsumidores({ lector, procesos = [] }) {
  const lista = [];
  if (lector) {
    const { correo, sujeto } = leerIdentidad(lector, "--lector");
    lista.push({
      id: "datos-cun-lector", tipo: "servicio",
      descripcion: "Cuenta lectora suplantada por las personas del grupo autorizado de Datos (acceso por grupo vía IAM).",
      correos: [correo], sujetos: [sujeto], emisores: EMISORES_GOOGLE, permisos: [PERMISO_LECTURA_COMPLETA],
    });
  }
  for (const p of procesos) {
    const j = String(p).indexOf("=");
    const id = String(p).slice(0, j).trim();
    const { correo, sujeto } = leerIdentidad(String(p).slice(j + 1), `--proceso ${id || "?"}`);
    lista.push({ id, tipo: "servicio", descripcion: "Proceso automático con cuenta de servicio propia.", correos: [correo], sujetos: [sujeto],
      emisores: EMISORES_GOOGLE, permisos: [PERMISO_LECTURA_COMPLETA] });
  }
  if (!lista.length) throw new Error("Indique al menos --lector o un --proceso.");
  const { errores } = validarConsumidores(lista);
  if (errores.length) throw new Error(errores.join(" "));
  return lista;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const arg = (n) => process.argv.filter((a) => a.startsWith(`--${n}=`)).map((a) => a.slice(n.length + 3));
    const lista = generarConsumidores({ lector: arg("lector")[0], procesos: arg("proceso") });
    const texto = `${JSON.stringify(lista, null, 2)}\n`;
    const salida = arg("salida")[0];
    if (salida) {
      fs.writeFileSync(salida, texto, "utf8");
      console.error(`Lista válida con ${lista.length} consumidor(es) → ${salida}`);
    } else process.stdout.write(texto);
  } catch (e) {
    console.error(`Rechazado: ${e.message}`);
    process.exit(1);
  }
}
