// /admin/responsables — responsables administrativos de los docentes (R2). La guardia de /admin ya aplicó el permiso de cada método
// (consultar: admin, coordinación, gestor, analista; asignar: admin y coordinación) y el alcance de gestor/analista.
import express from "express";
import { pool } from "../db.js";
import { responderError } from "../services/matrizService.js";
import { leerSemestreParam, resolverSemestre } from "../services/semestreAlcance.js";
import { asignarResponsable, consultarAsignaciones, historialResponsables } from "../services/responsablesService.js";
import { enAlcance, puede } from "../services/permisos.js";

const router = express.Router();

async function semestreDe(req) {
  const s = await resolverSemestre(pool, leerSemestreParam(req.query));
  return s.codigo;
}

router.get("/", async (req, res) => {
  try {
    const semestre = await semestreDe(req);
    if (!semestre) return res.json({ semestre: null, docentes: [], carga: [], candidatos: [], totales: null, aviso: "No hay un semestre activo." });
    const datos = await consultarAsignaciones(pool, { semestre, alcance: { ...req.alcance, responsableId: Number(req.user.id) } });
    res.json({ ...datos, puede_asignar: puede(req.user.rol, "responsables.asignar") && datos.admite_cambios });
  } catch (error) {
    responderError(res, error, "Error en GET /admin/responsables");
  }
});

router.get("/historial", async (req, res) => {
  try {
    const semestre = await semestreDe(req);
    if (!req.alcance.global && !enAlcance(req.alcance, req.query.docente_id)) return res.status(404).json({ error: "Docente no encontrado" });
    res.json({ semestre, historial: semestre ? await historialResponsables(pool, { docenteId: req.query.docente_id, semestre }) : [] });
  } catch (error) {
    responderError(res, error, "Error en GET /admin/responsables/historial");
  }
});

router.put("/asignaciones", async (req, res) => {
  try {
    const b = req.body ?? {};
    const semestre = typeof b.semestre === "string" && b.semestre.trim() ? b.semestre.trim().toUpperCase() : await semestreDe({ query: {} });
    if (!semestre) return res.status(409).json({ error: "No hay un semestre activo para asignar responsables." });
    const r = await asignarResponsable(pool, {
      docenteId: b.docente_id, tipo: b.tipo, responsableId: b.responsable_id ?? null, semestre, motivo: b.motivo, actorId: Number(req.user.id),
      esperadoResponsableId: Object.prototype.hasOwnProperty.call(b, "esperado_responsable_id") ? b.esperado_responsable_id : undefined,
    });
    res.json({ ok: true, semestre, ...r });
  } catch (error) {
    responderError(res, error, "Error en PUT /admin/responsables/asignaciones");
  }
});

export default router;
