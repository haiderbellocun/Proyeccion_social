import { clearSession, getSessionToken } from "./auth";

export const API_BASE = String(import.meta.env.VITE_API_URL || "").replace(/\/$/, "");

export async function apiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers || {});
  const token = getSessionToken();
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const response = await window.fetch(input, { ...init, headers });
  if (response.status === 401 && token) {
    // Sesión vencida o revocada (p. ej. a las 8 h o al inactivar la cuenta): se borra TODA la sesión (identidad, contexto y marcas de
    // demostración/pruebas, ver CLAVES_SESION) y se vuelve al inicio de sesión en lugar de dejar la pantalla con llamadas que fallan en silencio.
    clearSession();
    if (window.location.pathname !== "/") window.location.assign("/");
  }
  return response;
}
