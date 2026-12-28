import { createBrowserRouter } from "react-router";
import { lazy } from "react";
import { TeacherLayout } from "./components/TeacherLayout";
import { AdminLayout } from "./components/AdminLayout";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { RequierePermiso } from "./components/RequierePermiso";
import { permisoDePantalla } from "./config/permisosUi";
import { AdminInicio } from "./components/AdminInicio";

const Login = lazy(() => import("./pages/Login"));
const TeacherDashboard = lazy(() => import("./pages/TeacherDashboard"));
const MyProjects = lazy(() => import("./pages/MyProjects"));
const ProjectDetail = lazy(() => import("./pages/ProjectDetail"));
const ReportProgress = lazy(() => import("./pages/ReportProgress"));
const Evidences = lazy(() => import("./pages/Evidences"));
const ReportHistory = lazy(() => import("./pages/ReportHistory"));
const MatrizSeguimiento = lazy(() => import("./pages/MatrizSeguimiento"));
const TeacherProfile = lazy(() => import("./pages/TeacherProfile"));
const AdminDashboard = lazy(() => import("./pages/AdminDashboard"));
const ReportReview = lazy(() => import("./pages/ReportReview"));
const ReportsMetrics = lazy(() => import("./pages/ReportsMetrics"));
const SystemAdmin = lazy(() => import("./pages/SystemAdmin"));
const IndicadoresGrupo = lazy(() => import("./pages/IndicadoresGrupo"));
const AdminMatrizDocente = lazy(() => import("./pages/AdminMatrizDocente"));
const AvanceConsolidado = lazy(() => import("./pages/AvanceConsolidado"));
const ReportesInstitucionales = lazy(() => import("./pages/ReportesInstitucionales"));
const ImportarMatriz = lazy(() => import("./pages/ImportarMatriz"));
const Responsables = lazy(() => import("./pages/Responsables"));

/** Pantalla administrativa protegida por el permiso de su ruta (R3). El mapa ruta → permiso vive en config/permisosUi.ts y lo usan también
 *  los botones y enlaces, para que la interfaz no ofrezca pantallas que el perfil no puede abrir. Ruta desconocida ⇒ solo administración. */
const P = (ruta: string, C: React.ComponentType) => <RequierePermiso permiso={permisoDePantalla(`/admin/${ruta}`) ?? "sistema.administrar"}><C /></RequierePermiso>;

export const router = createBrowserRouter([
  { path: "/", Component: Login },
  {
    path: "/docente",
    element: (
      <ProtectedRoute role="docente">
        <TeacherLayout />
      </ProtectedRoute>
    ),
    children: [
      { index: true, Component: TeacherDashboard },
      { path: "matriz", Component: MatrizSeguimiento },
      { path: "proyectos", Component: MyProjects },
      { path: "proyectos/:id", Component: ProjectDetail },
      { path: "reportar", Component: ReportProgress },
      { path: "evidencias", Component: Evidences },
      { path: "historial", Component: ReportHistory },
      { path: "perfil", Component: TeacherProfile },
    ],
  },
  {
    path: "/admin",
    element: (
      <ProtectedRoute role="admin">
        <AdminLayout />
      </ProtectedRoute>
    ),
    children: [
      // Inicio: Panel global para admin/coordinación; Seguimiento (con su alcance) para gestor, analista y pasante.
      { index: true, element: <AdminInicio panel={AdminDashboard} /> },
      { path: "revision", element: P("revision", ReportReview) },
      { path: "reportes", element: P("reportes", ReportsMetrics) },
      { path: "avance", element: P("avance", AvanceConsolidado) },
      { path: "informes", element: P("informes", ReportesInstitucionales) },
      { path: "responsables", element: P("responsables", Responsables) },
      { path: "docentes/:docenteId/matriz", element: P("docentes/:docenteId/matriz", AdminMatrizDocente) },
      { path: "indicadores", element: P("indicadores", IndicadoresGrupo) },
      { path: "importar-matriz", element: P("importar-matriz", ImportarMatriz) },
      { path: "sistema", element: P("sistema", SystemAdmin) },
    ],
  },
]);
