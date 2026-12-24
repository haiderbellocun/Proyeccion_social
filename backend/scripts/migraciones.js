// Lista OFICIAL y ordenada de migraciones y sus compuertas. La usa scripts/migrate.js; las pruebas la importan para comprobar el orden
// y las dependencias reales (sin ejecutar nada). Agregar una migración = agregarla al final; nunca reordenar ni renombrar las aplicadas.

export const migrationFiles = [
  "fase1_esquema_base.sql",
  "fase2_indicadores.sql",
  "fase2b_perfil_por_docente.sql",
  "fase2c_catalogo_sin_duplicados.sql",
  "fase3a_evidencia_entregable.sql",
  "add_entregable_completado.sql",
  "fase4_convenios_split.sql",
  "fase4_matriz_grupos_plantillas.sql",
  "fase4_seed_grupos_plantillas.sql",
  "fase5_reportes_revision.sql",
  "fase6_reportes_campos_docente.sql",
  "fase7_grupo7.sql",
  "fase7_grupo7_plantillas.sql",
  "fase7_fix_grupos_2_6_13.sql",
  "fase7_fix_grupo2_completo.sql",
  "fase7_grupo15_plantillas_completas.sql",
  "fase8_borrador_estado.sql",
  "fase9_grupos_semestre.sql",
  "fase10_fix_estado_revision.sql",
  "fase13_google_auth_sin_password.sql",
  "fase14_notificaciones.sql",
  "fase15_integridad_semestres.sql",
  "fase16_integridad_programas.sql",
  "fase17_modelo_canonico.sql",
  "fase18_escuelas.sql",
  "fase19_entregables_operativos.sql",
  "fase20_notificaciones_interactivas.sql",
  "fase21_correos_notificaciones.sql",
  "fase22_bloque1_seguimiento.sql",
  "fase23_importacion_matrices.sql",
  "fase24_entregables_transversales.sql",
  "fase25_importacion_trazabilidad.sql",
  "fase26_evidencias.sql",
  "fase27_acceso_evidencias.sql",
  "fase28_docente_grupo_matriz.sql",
  "fase29_roles_responsables.sql",
  "fase30_documento_identidad.sql",
  "fase31_revision_preliminar.sql",
];

// Migraciones que NO se aplican por accidente: requieren una variable de entorno explícita porque deben desplegarse de forma
// coordinada con el código que las usa (aplicación A+B del historial docente–grupo; ver docs/BACKEND_BLOQUE3B_FASE_B.md).
// Sin la variable, el ejecutor la deja «Pendiente (NO aplicada)», no la registra y SE DETIENE ahí: ninguna migración posterior se aplica.
// Si detrás hay migraciones que sí se habrían aplicado, termina con código 3 (bloqueo de aplicación). Reglas completas en scripts/migrador.js.
export const migracionesConCompuerta = {
  "fase28_docente_grupo_matriz.sql": "PROYSOCIAL_APLICAR_FASE28",
  // Observaciones del piloto (docs/MEJORAS_PROYSOCIAL_OBSERVACIONES_PILOTO.md): requieren aprobación institucional de roles, permisos y
  // tratamiento del documento de identidad antes de aplicarse fuera de proysocial_test.
  "fase29_roles_responsables.sql": "PROYSOCIAL_APLICAR_FASE29",
  "fase30_documento_identidad.sql": "PROYSOCIAL_APLICAR_FASE30",
  // Fase 4B · Revisión preliminar (docs/FLUJO_PREAPROBACION.md §6): aditiva; depende de fase29 y, por orden, no se aplica mientras fase29
  // o fase30 sigan pendientes. Aplicarla NO activa el flujo (PROYSOCIAL_FLUJO_PREAPROBACION, desactivado por omisión).
  "fase31_revision_preliminar.sql": "PROYSOCIAL_APLICAR_FASE31",
};
