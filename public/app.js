async function leerErrorApi(respuesta, alternativa = `Error HTTP ${respuesta.status}`) {
  const datos = await respuesta.json().catch(() => null);
  const mensaje = typeof datos?.message === "string" && datos.message ? datos.message : alternativa;
  if (respuesta.status !== 429) return new Error(mensaje);
  const retryAfter = respuesta.headers.get("Retry-After");
  const seconds = /^[0-9]+$/.test(retryAfter ?? "")
    ? Number(retryAfter)
    : Math.ceil((Date.parse(retryAfter) - Date.now()) / 1000);
  const error = new Error(Number.isSafeInteger(seconds) && seconds > 0
    ? `${mensaje} Puedes reintentar en ${seconds} s.`
    : `${mensaje} Puedes volver a intentarlo más tarde.`);
  error.status = 429;
  return error;
}

const botonesNavegacion = document.querySelectorAll(".nav-item");
const secciones = document.querySelectorAll(".section");
const tituloPagina = document.getElementById("titulo-pagina");

const tablaClientes = document.getElementById("tabla-clientes");
const totalClientes = document.getElementById("total-clientes");
const totalCanciones = document.getElementById("total-canciones");
const conteoClientes = document.getElementById("conteo-clientes");
const buscarCliente = document.getElementById("buscar-cliente");
const mensajeClientes = document.getElementById("mensaje-clientes");

const estadoConexion = document.getElementById("estado-conexion");
const indicadorConexion = document.querySelector(".connection-badge");

let tokenAcceso = null;
let usuarioAutenticado = null;
let authProvider = "local";

function esAdministrador() {
  return usuarioAutenticado?.role === "ADMIN";
}

async function solicitarApi(ruta, opciones = {}) {
  const destino = new URL(ruta, window.location.origin);
  const sessionRoute = ["/identity/me", "/identity/logout"].includes(destino.pathname);
  if (destino.origin !== window.location.origin || (!destino.pathname.startsWith("/api/") && !sessionRoute)) {
    throw new Error("La solicitud debe dirigirse a la API local.");
  }
  const cabeceras = new Headers(opciones.headers);
  const token = tokenAcceso;
  if (token) cabeceras.set("Authorization", `Bearer ${token}`);
  if (!token && !["GET", "HEAD", "OPTIONS"].includes((opciones.method || "GET").toUpperCase())) {
    const csrf = document.cookie.split(";").map(value => value.trim()).find(value => value.startsWith("chinook_csrf="))?.slice("chinook_csrf=".length);
    if (csrf) cabeceras.set("X-CSRF-Token", decodeURIComponent(csrf));
  }
  const respuesta = await fetch(destino, { ...opciones, credentials: "same-origin", headers: cabeceras, cache: "no-store", redirect: "error" });
  const expiredCredential = token ? token === tokenAcceso : Boolean(usuarioAutenticado && authProvider !== "local");
  if (respuesta.status === 401 && expiredCredential && destino.pathname !== "/api/auth/logout") {
    tokenAcceso = null;
    usuarioAutenticado = null;
    authProvider = "local";
    const pagina = new URL(window.location.href);
    pagina.searchParams.set("sesion", "expirada");
    window.location.replace(pagina);
  }
  return respuesta;
}

const acceso = document.getElementById("acceso");
const formularioAcceso = document.getElementById("form-acceso");
const mensajeAcceso = document.getElementById("mensaje-acceso");
const alternarClave = formularioAcceso.querySelector("[data-login-toggle]");

function mostrarClave(visible) {
  formularioAcceso.elements.password.type = visible ? "text" : "password";
  alternarClave.textContent = visible ? "Hide" : "Show";
  alternarClave.setAttribute("aria-label", visible ? "Hide password" : "Show password");
}

mostrarClave(false);
alternarClave.addEventListener("click", () => mostrarClave(formularioAcceso.elements.password.type === "password"));

acceso.addEventListener("cancel", (evento) => evento.preventDefault());
const paginaAcceso = new URL(window.location.href);
const mensajeOAuth = document.getElementById("oauth-message");
const oauthErrorMessages = {
  cancelled: "Sign-in was cancelled.", invalid_flow: "The sign-in request expired or was invalid. Please try again.",
  provider_error: "The identity provider could not complete sign-in.", not_enrolled: "This verified account is not enrolled. Ask an administrator to approve its provider subject.",
  not_authorized: "Your identity was verified, but the required API permission was not granted.",
};
if (paginaAcceso.searchParams.get("sesion") === "expirada") {
  mensajeAcceso.textContent = "Your session expired. Please sign in again.";
  paginaAcceso.searchParams.delete("sesion");
}
const oauthError = paginaAcceso.searchParams.get("oauth_error");
if (oauthError) {
  mensajeOAuth.textContent = oauthErrorMessages[oauthError] || "Sign-in could not be completed.";
  paginaAcceso.searchParams.delete("oauth_error");
}
if (paginaAcceso.searchParams.has("sesion") || oauthError) window.history.replaceState(null, "", paginaAcceso);
acceso.showModal();

async function loadOAuthProviders() {
  try {
    const response = await fetch("/identity/providers", { cache: "no-store", credentials: "same-origin" });
    if (!response.ok) throw new Error("Provider configuration is unavailable.");
    const configured = await response.json();
    document.querySelectorAll("[data-provider]").forEach(button => {
      const enabled = configured[button.dataset.provider]?.enabled === true;
      button.disabled = !enabled;
      button.title = enabled ? `Continue with ${button.textContent}` : `${button.textContent} sign-in is not configured.`;
    });
  } catch {
    document.querySelectorAll("[data-provider]").forEach(button => { button.disabled = true; });
    mensajeOAuth.textContent = "External sign-in providers are currently unavailable.";
  }
}

document.querySelectorAll("[data-provider]").forEach(button => button.addEventListener("click", () => {
  if (button.disabled) return;
  const provider = button.dataset.provider;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  mensajeOAuth.textContent = `Redirecting to ${button.textContent.trim()}…`;
  requestAnimationFrame(() => window.location.assign(`/identity/${encodeURIComponent(provider)}`));
}));
loadOAuthProviders();

function displayVerifiedSecurity(session) {
  const details = document.getElementById("security-details");
  const security = session.security || {};
  const profile = session.profile || {};
  const rows = [
    ["Authentication status", "Verified"], ["Provider", session.provider || "local"],
    ["Name", profile.name || session.user.username], ["Email", profile.email || "Not provided"],
    ["Role", session.user.role], ["Token type", security.tokenType || "Application JWT"],
    ["Signing algorithm", security.algorithm || "HS256"], ["Issuer", security.issuer || "Not available"],
    ["Audience", Array.isArray(security.audience) ? security.audience.join(", ") : security.audience || "Not available"],
    ["Subject", security.subject || String(session.user.id)],
    ["Issued at", security.issuedAt ? new Date(security.issuedAt * 1000).toLocaleString() : "Not available"],
    ["Expires at", security.expiresAt ? new Date(security.expiresAt * 1000).toLocaleString() : "Not available"],
    ["Remaining session time", security.expiresAt ? `${Math.max(0, Math.ceil(security.expiresAt - Date.now() / 1000))} seconds` : "Not available"],
    ["Granted permissions", Array.isArray(security.permissions) && security.permissions.length ? security.permissions.join(", ") : "Role-based application access"],
  ];
  details.replaceChildren(...rows.map(([label, value]) => {
    const item = document.createElement("div");
    const term = document.createElement("dt"); term.textContent = label;
    const description = document.createElement("dd"); description.textContent = String(value);
    item.append(term, description); return item;
  }));
  const preview = document.getElementById("security-token-preview");
  if (security.header && security.payload && security.signatureVerified === true) {
    preview.hidden = false;
    document.getElementById("security-header").textContent = JSON.stringify(security.header, null, 2);
    document.getElementById("security-payload").textContent = JSON.stringify(security.payload, null, 2);
    document.getElementById("security-signature").textContent = "Signature status: verified by the server. The raw token and signature are not displayed.";
  } else preview.hidden = true;
}

function showAuthenticatedSession(user, session = {}) {
  usuarioAutenticado = user;
  authProvider = session.provider || "local";
  const profile = session.profile || {};
  document.getElementById("identidad-sesion").textContent = profile.name || user.username;
  document.getElementById("inicial-sesion").textContent = Array.from(profile.name || user.username)[0]?.toLocaleUpperCase("en") ?? "";
  document.getElementById("rol-sesion").textContent = user.role;
  const picture = document.getElementById("foto-sesion");
  if (typeof profile.picture === "string" && /^https:\/\//.test(profile.picture)) {
    picture.src = profile.picture;
    picture.referrerPolicy = "no-referrer";
    picture.hidden = false;
    document.getElementById("inicial-sesion").hidden = true;
  } else {
    picture.removeAttribute("src"); picture.hidden = true;
    document.getElementById("inicial-sesion").hidden = false;
  }
  document.querySelectorAll("[data-admin]").forEach(element => { element.hidden = user.role !== "ADMIN"; });
  document.getElementById("app-panel").hidden = false;
  acceso.close();
  displayVerifiedSecurity({ ...session, user });
  document.dispatchEvent(new Event("chinook:sesion"));
}

async function restoreExternalSession() {
  try {
    const response = await fetch("/identity/me", { cache: "no-store", credentials: "same-origin" });
    if (response.ok) {
      const session = await response.json();
      showAuthenticatedSession(session.user, session);
    }
  } catch { /* Local sign-in remains available when no external session exists. */ }
}
restoreExternalSession();

formularioAcceso.addEventListener("submit", async (evento) => {
  evento.preventDefault();
  const boton = formularioAcceso.querySelector('button[type="submit"]');
  const etiqueta = boton.firstChild;
  const textoOriginal = etiqueta.textContent;
  boton.disabled = true;
  etiqueta.textContent = "Signing in… ";
  mensajeAcceso.textContent = "";
  const campos = new FormData(formularioAcceso);
  try {
    const respuesta = await solicitarApi("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: campos.get("username"), password: campos.get("password") }),
    });
    if (!respuesta.ok) throw await leerErrorApi(respuesta, "Sign-in failed.");
    const sesion = await respuesta.json();
    tokenAcceso = sesion.token;
    const responseProfile = await solicitarApi("/identity/me");
    const sessionInfo = responseProfile.ok ? await responseProfile.json() : { user: sesion.user, provider: "local" };
    showAuthenticatedSession(sesion.user, sessionInfo);
  } catch (error) {
    mensajeAcceso.textContent = error.message;
  } finally {
    formularioAcceso.elements.password.value = "";
    mostrarClave(false);
    etiqueta.textContent = textoOriginal;
    boton.disabled = false;
  }
});

document.getElementById("cerrar-sesion").addEventListener("click", async (evento) => {
  const boton = evento.currentTarget;
  boton.disabled = true;
  let logoutUrl;
  try {
    const endpoint = authProvider === "auth0" ? "/identity/logout?provider=auth0" : "/api/auth/logout";
    const response = await solicitarApi(endpoint, { method: "POST", signal: AbortSignal.timeout(3000) });
    if (authProvider === "auth0" && response.ok) {
      const result = await response.json();
      if (typeof result.logoutUrl === "string") {
        logoutUrl = result.logoutUrl;
      }
    }
  } catch {
    // La sesión local puede terminar aunque la API esté fuera de alcance.
  } finally {
    tokenAcceso = null;
    usuarioAutenticado = null;
    if (logoutUrl) window.location.assign(logoutUrl);
    else window.location.reload();
  }
});

document.querySelectorAll("[data-security-test]").forEach(button => button.addEventListener("click", async () => {
  const checks = {
    profile: { method: "GET", url: "/identity/me", authenticated: true },
    invoices: { method: "GET", url: "/api/facturas", authenticated: true },
    audit: { method: "GET", url: "/api/auditoria", authenticated: true },
    anonymous: { method: "GET", url: "/api/facturas", authenticated: false },
    invalid: { method: "GET", url: "/api/facturas", authenticated: "invalid" },
  };
  const check = checks[button.dataset.securityTest];
  const output = document.getElementById("security-test-results");
  button.disabled = true;
  try {
    const headers = new Headers();
    if (check.authenticated === "invalid") headers.set("Authorization", "Bearer invalid.signature.token");
    else if (check.authenticated && tokenAcceso) headers.set("Authorization", `Bearer ${tokenAcceso}`);
    const response = await fetch(check.url, { method: check.method, headers, credentials: check.authenticated ? "same-origin" : "omit", cache: "no-store" });
    const body = await response.json().catch(() => null);
    const item = document.createElement("p");
    item.textContent = `${check.method} ${check.url} — HTTP ${response.status}: ${response.ok ? "request succeeded" : body?.code || "request rejected"}`;
    output.prepend(item);
  } catch {
    const item = document.createElement("p"); item.textContent = `${check.method} ${check.url} — request could not reach the API.`; output.prepend(item);
  } finally { button.disabled = false; }
}));

let clientes = [];
let paginaCanciones = 1;
let totalPaginasCanciones = 1;
let catalogoInicializado = false;
let solicitudCatalogo = 0;

const nombresSecciones = {
  inicio: "Panel principal",
  clientes: "Gestión de clientes",
  catalogo: "Catálogo musical",
  facturas: "Facturación",
  laboratorio: "Arquitectura y ACID",
  "gestion-errores": "Gestión de errores y resiliencia",
};

// Navegación principal
function mostrarSeccion(nombre) {
  botonesNavegacion.forEach((boton) => {
    boton.classList.toggle("active", boton.dataset.section === nombre);
  });

  secciones.forEach((seccion) => {
    seccion.classList.toggle("active", seccion.id === nombre);
  });

  tituloPagina.textContent = nombresSecciones[nombre];

  if (nombre === "catalogo" && !catalogoInicializado) {
    catalogoInicializado = true;
    cargarCanciones().catch(console.error);
  }
}

// Estado de conexión
function establecerConexion(conectado) {
  indicadorConexion.classList.toggle("online", conectado);
  indicadorConexion.classList.toggle("offline", !conectado);

  estadoConexion.textContent = conectado
    ? "API disponible"
    : "Sin conexión con la API";
}

// Funciones compartidas para tablas
function agregarCelda(fila, valor) {
  const celda = document.createElement("td");
  celda.textContent = String(valor ?? "");
  fila.appendChild(celda);
}

function mostrarMensajeTabla(tabla, mensaje, columnas) {
  tabla.replaceChildren();

  const fila = document.createElement("tr");
  const celda = document.createElement("td");

  celda.colSpan = columnas;
  celda.textContent = mensaje;

  fila.appendChild(celda);
  tabla.appendChild(fila);
}

// Módulo de clientes
function mostrarClientes(lista) {
  tablaClientes.replaceChildren();

  if (lista.length === 0) {
    mostrarMensajeTabla(tablaClientes, "No se encontraron clientes.", 4);
    return;
  }

  const fragmento = document.createDocumentFragment();

  lista.forEach((cliente) => {
    const fila = document.createElement("tr");

    agregarCelda(fila, cliente.CustomerId);

    agregarCelda(fila, `${cliente.FirstName} ${cliente.LastName}`);

    agregarCelda(fila, cliente.Email);
    agregarCelda(fila, cliente.Country);

    fragmento.appendChild(fila);
  });

  tablaClientes.appendChild(fragmento);
}

function filtrarClientes() {
  const texto = buscarCliente.value.trim().toLowerCase();

  const filtrados = clientes.filter((cliente) => {
    const informacion = [
      cliente.CustomerId,
      cliente.FirstName,
      cliente.LastName,
      cliente.Email,
      cliente.Country,
    ]
      .join(" ")
      .toLowerCase();

    return informacion.includes(texto);
  });

  mostrarClientes(filtrados);

  conteoClientes.textContent = `${filtrados.length} de ${clientes.length} clientes`;
}

async function cargarClientes() {
  mensajeClientes.textContent = "Consultando PostgreSQL...";
  mensajeClientes.classList.remove("error");

  try {
    const respuesta = await solicitarApi("/api/clientes");

    if (!respuesta.ok) throw await leerErrorApi(respuesta);

    const datos = await respuesta.json();

    if (!Array.isArray(datos.clientes)) {
      throw new TypeError("Respuesta de clientes no válida");
    }

    clientes = datos.clientes;
    totalClientes.textContent = clientes.length;
    mensajeClientes.textContent = "";

    establecerConexion(true);
    filtrarClientes();
  } catch (error) {
    console.error("Error al cargar clientes:", error);

    clientes = [];
    totalClientes.textContent = "--";
    conteoClientes.textContent = "Consulta no disponible";

    mostrarMensajeTabla(
      tablaClientes,
      "No fue posible recuperar los clientes.",
      4,
    );

    mensajeClientes.textContent =
      error.status === 429 ? error.message : "Error al consultar el servicio. Intenta actualizar.";

    mensajeClientes.classList.add("error");
    establecerConexion(false);
  }
}

// Módulo de catálogo musical
function prepararCatalogo() {
  const seccionCatalogo = document.getElementById("catalogo");

  seccionCatalogo.innerHTML = `
        <div class="section-heading">
            <div>
                <h2>Catálogo musical</h2>
                <p>
                    Consulta las pistas musicales almacenadas
                    en PostgreSQL.
                </p>
            </div>
            <button id="btn-actualizar-canciones"
                    class="btn-primary">
                Actualizar catálogo
            </button>
        </div>

        <div class="panel">
            <div class="table-toolbar">
                <div>
                    <h3>Canciones disponibles</h3>
                    <p id="conteo-canciones">
                        Consulta pendiente
                    </p>
                </div>

                <form id="form-buscar-canciones"
                      class="catalogo-busqueda">
                    <input
                        id="buscar-cancion"
                        type="search"
                        maxlength="100"
                        placeholder="Buscar canción..."
                        aria-label="Buscar canción">

                    <button type="submit"
                            class="btn-primary">
                        Buscar
                    </button>
                </form>
            </div>

            <p id="mensaje-canciones"
               class="feedback"
               aria-live="polite"></p>

            <div class="table-container">
                <table>
                    <thead>
                        <tr>
                            <th>ID</th>
                            <th>Canción</th>
                            <th>Compositor</th>
                            <th>Duración</th>
                            <th>Precio</th>
                        </tr>
                    </thead>
                    <tbody id="tabla-canciones">
                        <tr>
                            <td colspan="5">
                                Selecciona el catálogo para consultar.
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>

            <div class="pagination">
                <button id="pagina-anterior"
                        class="btn-secondary"
                        type="button">
                    Anterior
                </button>

                <span id="indicador-pagina">
                    Página 1
                </span>

                <button id="pagina-siguiente"
                        class="btn-secondary"
                        type="button">
                    Siguiente
                </button>
            </div>
        </div>
    `;

  document
    .getElementById("form-buscar-canciones")
    .addEventListener("submit", (evento) => {
      evento.preventDefault();
      paginaCanciones = 1;
      cargarCanciones().catch(console.error);
    });

  document
    .getElementById("btn-actualizar-canciones")
    .addEventListener("click", () => {
      cargarCanciones().catch(console.error);
    });

  document.getElementById("pagina-anterior").addEventListener("click", () => {
    if (paginaCanciones > 1) {
      paginaCanciones -= 1;
      cargarCanciones().catch(console.error);
    }
  });

  document.getElementById("pagina-siguiente").addEventListener("click", () => {
    if (paginaCanciones < totalPaginasCanciones) {
      paginaCanciones += 1;
      cargarCanciones().catch(console.error);
    }
  });
}

function formatearDuracion(milisegundos) {
  const segundos = Math.floor(Number(milisegundos) / 1000);
  const minutos = Math.floor(segundos / 60);
  const segundosRestantes = segundos % 60;

  return `${minutos}:${String(segundosRestantes).padStart(2, "0")}`;
}

function formatearPrecio(precio) {
  return `$${Number(precio).toFixed(2)}`;
}

function mostrarCanciones(canciones) {
  const tabla = document.getElementById("tabla-canciones");

  tabla.replaceChildren();

  if (canciones.length === 0) {
    mostrarMensajeTabla(tabla, "No se encontraron canciones.", 5);
    return;
  }

  const fragmento = document.createDocumentFragment();

  canciones.forEach((cancion) => {
    const fila = document.createElement("tr");

    agregarCelda(fila, cancion.TrackId);
    agregarCelda(fila, cancion.Name);
    agregarCelda(fila, cancion.Composer || "No especificado");

    agregarCelda(fila, formatearDuracion(cancion.Milliseconds));

    agregarCelda(fila, formatearPrecio(cancion.UnitPrice));

    fragmento.appendChild(fila);
  });

  tabla.appendChild(fragmento);
}

function actualizarPaginacion() {
  document.getElementById("indicador-pagina").textContent =
    `Página ${paginaCanciones} de ${totalPaginasCanciones}`;

  document.getElementById("pagina-anterior").disabled = paginaCanciones <= 1;

  document.getElementById("pagina-siguiente").disabled =
    paginaCanciones >= totalPaginasCanciones;
}

async function cargarCanciones() {
  const numeroSolicitud = ++solicitudCatalogo;
  const tabla = document.getElementById("tabla-canciones");
  const mensaje = document.getElementById("mensaje-canciones");
  const conteo = document.getElementById("conteo-canciones");

  const busqueda = document.getElementById("buscar-cancion").value.trim();

  mensaje.textContent = "Consultando catálogo...";
  mensaje.classList.remove("error");

  document.getElementById("pagina-anterior").disabled = true;
  document.getElementById("pagina-siguiente").disabled = true;

  try {
    const parametros = new URLSearchParams({
      buscar: busqueda,
      pagina: String(paginaCanciones),
    });

    const respuesta = await solicitarApi(`/api/canciones?${parametros.toString()}`);

    if (!respuesta.ok) throw await leerErrorApi(respuesta);

    const datos = await respuesta.json();

    if (!Array.isArray(datos.canciones)) {
      throw new TypeError("Respuesta de catálogo no válida");
    }

    // Evitar que una respuesta antigua reemplace una nueva.
    if (numeroSolicitud !== solicitudCatalogo) {
      return;
    }

    paginaCanciones = datos.pagina;
    totalPaginasCanciones = datos.totalPaginas;

    if (!busqueda) {
      totalCanciones.textContent = new Intl.NumberFormat("es-EC").format(datos.total);
    }

    mostrarCanciones(datos.canciones);

    conteo.textContent = `${datos.total} canciones encontradas`;

    mensaje.textContent = "";
    actualizarPaginacion();
    establecerConexion(true);
  } catch (error) {
    if (numeroSolicitud !== solicitudCatalogo) {
      return;
    }

    console.error("Error al cargar canciones:", error);

    mostrarMensajeTabla(tabla, "No fue posible recuperar el catálogo.", 5);

    mensaje.textContent =
      error.status === 429 ? error.message : "No se pudo consultar el catálogo. Intenta nuevamente.";

    mensaje.classList.add("error");
    conteo.textContent = "Consulta no disponible";
    if (!busqueda) totalCanciones.textContent = "--";

    actualizarPaginacion();
    establecerConexion(false);
  }
}

// Eventos de navegación
botonesNavegacion.forEach((boton) => {
  boton.addEventListener("click", () => {
    mostrarSeccion(boton.dataset.section);
  });
});

// Eventos del módulo de clientes
buscarCliente.addEventListener("input", filtrarClientes);

document.getElementById("btn-actualizar").addEventListener("click", () => {
  cargarClientes().catch(console.error);
});

// Inicializar componentes
prepararCatalogo();
catalogoInicializado = true;
document.addEventListener("chinook:sesion", () => {
  cargarClientes().catch(console.error);
  cargarCanciones().catch(console.error);
});


