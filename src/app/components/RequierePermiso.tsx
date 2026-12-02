import type { ReactNode } from "react";
import { Link } from "react-router";
import { inicioDe, puede } from "../config/auth";
import { useCurrentUser } from "../hooks/useCurrentUser";

/**
 * R3 · Guarda de pantalla por permiso. Solo evita mostrar una pantalla que el perfil no usa: la autorización real la aplica el servidor en
 * cada endpoint (un acceso directo por URL a una API sin permiso responde 403/404 de todos modos).
 */
export function RequierePermiso({ permiso, children }: { permiso: string; children: ReactNode }) {
  const user = useCurrentUser();
  if (puede(user, permiso)) return <>{children}</>;
  return (
    <div className="b2-scope b2-vista">
      <div className="b2-pg">
        <div className="b2-alert" role="alert">
          <span>Tu perfil no tiene acceso a esta sección.</span>
          <Link className="b2-btn b2-btn-sm" to={inicioDe(user)}>Ir a mi inicio</Link>
        </div>
      </div>
    </div>
  );
}
