// Protección OPERATIVA del servicio (no es una restricción de acceso a los datos): no existe un tope de volumen total extraíble.
//   · Tasa por consumidor: ventana deslizante de 60 s (429 + Retry-After).
//   · Concurrencia por consumidor: peticiones simultáneas (429).
//   · Concurrencia global: protege la base compartida con el piloto (503 + Retry-After).
// En memoria y por instancia: con N instancias el límite efectivo es N veces mayor (documentado en la guía de despliegue).
import { ErrorApi } from "./errores.js";

export function crearLimitador({ porMinuto, concurrenciaPorConsumidor, concurrenciaGlobal, ahora = () => Date.now() }) {
  const ventanas = new Map(); // consumidor -> [marcas]
  const activas = new Map();
  let activasGlobal = 0;
  return (req, res, next) => {
    const id = req.consumidor?.id ?? "anonimo";
    const t = ahora();
    const marcas = (ventanas.get(id) ?? []).filter((m) => t - m < 60_000);
    if (marcas.length >= porMinuto) {
      const espera = Math.max(1, Math.ceil((60_000 - (t - marcas[0])) / 1000));
      ventanas.set(id, marcas);
      return next(new ErrorApi(429, "limite_excedido", `Superó ${porMinuto} peticiones por minuto. Reintente en ${espera} s.`, {
        encabezados: { "Retry-After": String(espera), "RateLimit-Limit": String(porMinuto), "RateLimit-Remaining": "0", "RateLimit-Reset": String(espera) },
      }));
    }
    if ((activas.get(id) ?? 0) >= concurrenciaPorConsumidor) {
      return next(new ErrorApi(429, "limite_excedido", `Máximo ${concurrenciaPorConsumidor} peticiones simultáneas por consumidor.`, { encabezados: { "Retry-After": "1" } }));
    }
    if (activasGlobal >= concurrenciaGlobal) {
      return next(new ErrorApi(503, "no_disponible", "El servicio está ocupado. Reintente en unos segundos.", { encabezados: { "Retry-After": "2" } }));
    }
    marcas.push(t);
    ventanas.set(id, marcas);
    activas.set(id, (activas.get(id) ?? 0) + 1);
    activasGlobal += 1;
    res.setHeader("RateLimit-Limit", String(porMinuto));
    res.setHeader("RateLimit-Remaining", String(Math.max(0, porMinuto - marcas.length)));
    let liberada = false;
    const liberar = () => {
      if (liberada) return;
      liberada = true;
      activas.set(id, Math.max(0, (activas.get(id) ?? 1) - 1));
      activasGlobal = Math.max(0, activasGlobal - 1);
    };
    res.once("finish", liberar);
    res.once("close", liberar);
    next();
  };
}
