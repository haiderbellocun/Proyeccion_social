import type { ComponentType } from "react";
import { Navigate } from "react-router";
import { inicioDe, puede } from "../config/auth";
import { useCurrentUser } from "../hooks/useCurrentUser";

/** Inicio del portal administrativo según el perfil: el Panel global o, sin ese permiso, la pantalla de inicio que le corresponde. */
export function AdminInicio({ panel: Panel }: { panel: ComponentType }) {
  const user = useCurrentUser();
  if (puede(user, "panel.global")) return <Panel />;
  return <Navigate to={inicioDe(user)} replace />;
}
