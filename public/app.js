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

// Identidad fija para que el Proxy siga registrando las operaciones.
const usuarioActual = "cajero1";

const fetchOriginal = window.fetch.bind(window);

window.fetch = (recurso, opciones = {}) => {
  const metodo = (opciones.method || "GET").toUpperCase();

  if (metodo === "GET" || !String(recurso).startsWith("/api/facturas")) {
    return fetchOriginal(recurso, opciones);
  }

  const cabeceras = new Headers(opciones.headers || {});
  cabeceras.set("X-Usuario", encodeURIComponent(usuarioActual));

  return fetchOriginal(recurso, { ...opciones, headers: cabeceras });
};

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
    const respuesta = await fetch("/api/clientes");

    if (!respuesta.ok) {
      throw new Error(`Error HTTP ${respuesta.status}`);
    }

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
      "Error al consultar el servicio. Intenta actualizar.";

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

    const respuesta = await fetch(`/api/canciones?${parametros.toString()}`);

    if (!respuesta.ok) {
      throw new Error(`Error HTTP ${respuesta.status}`);
    }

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
      "No se pudo consultar el catálogo. Intenta nuevamente.";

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
cargarClientes().catch(console.error);
cargarCanciones().catch(console.error);


