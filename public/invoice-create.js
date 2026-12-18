const panelCreacion = document.createElement("dialog");

panelCreacion.className = "formulario-factura modal-factura";
panelCreacion.setAttribute("aria-labelledby", "titulo-nueva-factura");

panelCreacion.innerHTML = `
    <header class="modal-heading invoice-create-heading">
        <div>
            <p class="eyebrow">Facturación</p>
            <h2 id="titulo-nueva-factura">Nueva factura</h2>
            <p class="modal-description">Selecciona un cliente y agrega los artículos que vas a facturar.</p>
        </div>
        <button type="button" class="btn-secondary modal-close" aria-label="Cerrar ventana" data-cerrar-modal>×</button>
    </header>

    <form id="form-nueva-factura">
        <div class="invoice-form-grid">
            <div class="campo-factura cliente-factura">
                <label for="factura-cliente">Cliente</label>
                <select id="factura-cliente" required>
                    <option value="">Cargando clientes...</option>
                </select>
            </div>

            <div class="campo-factura buscador-factura">
                <label for="factura-buscar">Buscar artículos</label>
                <div class="invoice-search-control">
                    <input
                        type="search"
                        id="factura-buscar"
                        placeholder="Nombre de la canción"
                        maxlength="100">
                    <button type="button" class="btn-secondary" id="factura-buscar-btn">
                        Buscar
                    </button>
                </div>
            </div>
        </div>

        <div id="factura-resultados" class="invoice-search-results" role="status" aria-live="polite"></div>

        <div class="invoice-items-heading">
            <h3>Detalle de factura</h3>
            <p>Agrega una o más canciones al detalle.</p>
        </div>

        <div class="table-container invoice-cart-table">
            <table>
                <thead>
                    <tr>
                        <th>Canción</th>
                        <th>Precio</th>
                        <th>Cantidad</th>
                        <th>Subtotal</th>
                        <th>Acción</th>
                    </tr>
                </thead>

                <tbody id="factura-carrito">
                    <tr>
                        <td colspan="5">
                            No hay canciones seleccionadas.
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>

        <div class="invoice-create-footer">
          <div class="invoice-total">
            <span>Total de compra</span>
            <strong id="factura-total">$0.00</strong>
          </div>

          <div class="invoice-create-actions">
            <button type="button" class="btn-secondary" data-cerrar-modal>Cancelar</button>
            <button type="submit" id="factura-guardar" class="btn-primary">
                Guardar factura
            </button>
          </div>
        </div>

        <output
            id="factura-mensaje"
            class="feedback"
            aria-live="polite"></output>
    </form>
`;

document.body.append(panelCreacion);

document.getElementById("btn-nueva-factura").addEventListener("click", () => panelCreacion.showModal());
panelCreacion.querySelectorAll("[data-cerrar-modal]").forEach((boton) => {
  boton.addEventListener("click", () => panelCreacion.close());
});
panelCreacion.addEventListener("click", (event) => {
  if (event.target === panelCreacion) panelCreacion.close();
});

const selectCliente = document.getElementById("factura-cliente");
const buscarFactura = document.getElementById("factura-buscar");
const resultadosBusqueda = document.getElementById("factura-resultados");
const tablaCarrito = document.getElementById("factura-carrito");
const totalFactura = document.getElementById("factura-total");
const mensajeFactura = document.getElementById("factura-mensaje");
const botonGuardar = document.getElementById("factura-guardar");

let carrito = [];
let cargandoFactura = false;

function mostrarMensajeFactura(texto, error = false) {
  mensajeFactura.textContent = texto;
  mensajeFactura.classList.toggle("error", error);
}

function convertirCentavos(precio) {
  return Math.round(Number(precio) * 100);
}

function mostrarMoneda(centavos) {
  return `$${(centavos / 100).toFixed(2)}`;
}

function crearCeldaCarrito(fila, contenido) {
  const celda = document.createElement("td");
  celda.textContent = String(contenido);
  fila.appendChild(celda);
  return celda;
}

async function cargarClientesFactura() {
  const respuesta = await solicitarApi("/api/clientes");

  if (!respuesta.ok) throw await leerErrorApi(respuesta, "No se pudieron consultar los clientes");

  const datos = await respuesta.json();

  if (!Array.isArray(datos.clientes)) {
    throw new TypeError("La lista de clientes no es válida");
  }

  selectCliente.replaceChildren();

  const inicial = document.createElement("option");
  inicial.value = "";
  inicial.textContent = "Selecciona un cliente";
  selectCliente.appendChild(inicial);

  datos.clientes.forEach((cliente) => {
    const opcion = document.createElement("option");

    opcion.value = String(cliente.CustomerId);
    opcion.textContent = `${cliente.FirstName} ${cliente.LastName}`;

    selectCliente.appendChild(opcion);
  });
}

function renderizarCarrito() {
  tablaCarrito.replaceChildren();

  if (carrito.length === 0) {
    const fila = document.createElement("tr");
    crearCeldaCarrito(fila, "No hay canciones seleccionadas.").colSpan = 5;

    tablaCarrito.appendChild(fila);
  }

  let totalCentavos = 0;

  carrito.forEach((item) => {
    const fila = document.createElement("tr");

    crearCeldaCarrito(fila, item.nombre);
    crearCeldaCarrito(fila, mostrarMoneda(item.precioCentavos));

    const celdaCantidad = document.createElement("td");
    const entrada = document.createElement("input");

    entrada.type = "number";
    entrada.min = "1";
    entrada.max = "10";
    entrada.step = "1";
    entrada.value = String(item.cantidad);
    entrada.className = "cantidad-factura";
    entrada.setAttribute("aria-label", `Cantidad de ${item.nombre}`);

    entrada.addEventListener("change", () => {
      const nuevaCantidad = Number(entrada.value);

      if (
        !Number.isSafeInteger(nuevaCantidad) ||
        nuevaCantidad < 1 ||
        nuevaCantidad > 10
      ) {
        entrada.value = String(item.cantidad);

        mostrarMensajeFactura("La cantidad debe estar entre 1 y 10.", true);
        return;
      }

      item.cantidad = nuevaCantidad;
      renderizarCarrito();
    });

    celdaCantidad.appendChild(entrada);
    fila.appendChild(celdaCantidad);

    const subtotal = item.precioCentavos * item.cantidad;
    totalCentavos += subtotal;

    crearCeldaCarrito(fila, mostrarMoneda(subtotal));

    const celdaAcciones = document.createElement("td");
    const eliminar = document.createElement("button");

    eliminar.type = "button";
    eliminar.className = "btn-secondary";
    eliminar.textContent = "Quitar";

    eliminar.addEventListener("click", () => {
      carrito = carrito.filter((cancion) => cancion.trackId !== item.trackId);

      renderizarCarrito();
    });

    celdaAcciones.appendChild(eliminar);
    fila.appendChild(celdaAcciones);

    tablaCarrito.appendChild(fila);
  });

  totalFactura.textContent = mostrarMoneda(totalCentavos);
}

function agregarCancion(cancion) {
  if (carrito.some((item) => item.trackId === cancion.TrackId)) {
    mostrarMensajeFactura("Esta canción ya está en la factura.", true);
    return;
  }

  if (carrito.length >= 20) {
    mostrarMensajeFactura("Solo se permiten 20 canciones por factura.", true);
    return;
  }

  carrito.push({
    trackId: cancion.TrackId,
    nombre: cancion.Name,
    precioCentavos: convertirCentavos(cancion.UnitPrice),
    cantidad: 1,
  });

  mostrarMensajeFactura("");
  renderizarCarrito();
}

async function buscarCancionesFactura() {
  const texto = buscarFactura.value.trim();

  resultadosBusqueda.replaceChildren();
  resultadosBusqueda.textContent = "Buscando canciones...";

  try {
    const parametros = new URLSearchParams({
      buscar: texto,
      pagina: "1",
    });

    const respuesta = await solicitarApi(`/api/canciones?${parametros.toString()}`);

    if (!respuesta.ok) throw await leerErrorApi(respuesta, "No se pudo consultar el catálogo");

    const datos = await respuesta.json();

    if (!Array.isArray(datos.canciones)) {
      throw new TypeError("La respuesta del catálogo no es válida");
    }

    resultadosBusqueda.replaceChildren();

    if (datos.canciones.length === 0) {
      resultadosBusqueda.textContent = "No se encontraron canciones.";
      return;
    }

    const encabezado = document.createElement("p");
    encabezado.textContent = `Resultados: ${datos.total}. Se muestran hasta 20.`;
    resultadosBusqueda.appendChild(encabezado);

    datos.canciones.forEach((cancion) => {
      const fila = document.createElement("div");
      fila.className = "resultado-cancion";

      const descripcion = document.createElement("span");
      descripcion.textContent =
        `${cancion.Name} — ` +
        mostrarMoneda(convertirCentavos(cancion.UnitPrice));

      const boton = document.createElement("button");
      boton.type = "button";
      boton.className = "btn-secondary";
      boton.textContent = "Agregar";

      boton.addEventListener("click", () => {
        agregarCancion(cancion);
      });

      fila.append(descripcion, boton);
      resultadosBusqueda.appendChild(fila);
    });
  } catch (error) {
    console.error(error);

    resultadosBusqueda.textContent = error.status === 429 ? error.message : "Error al buscar canciones.";
  }
}

async function guardarNuevaFactura(evento) {
  evento.preventDefault();

  if (cargandoFactura) {
    return;
  }

  const clienteId = Number(selectCliente.value);

  if (!Number.isSafeInteger(clienteId) || clienteId < 1) {
    mostrarMensajeFactura("Selecciona un cliente.", true);
    return;
  }

  if (carrito.length === 0) {
    mostrarMensajeFactura("Agrega al menos una canción.", true);
    return;
  }

  const datos = {
    clienteId,
    detalles: carrito.map((item) => ({
      trackId: item.trackId,
      cantidad: item.cantidad,
    })),
  };

  cargandoFactura = true;
  botonGuardar.disabled = true;
  mostrarMensajeFactura("Registrando factura...");

  try {
    const respuesta = await solicitarApi("/api/facturas", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(datos),
    });

    if (!respuesta.ok) throw await leerErrorApi(respuesta, "No se pudo crear la factura");
    const resultado = await respuesta.json();

    carrito = [];
    renderizarCarrito();

    mostrarMensajeFactura(
      `Factura ${resultado.factura.facturaId} ` +
        `registrada correctamente. ` +
        `Total: $${resultado.factura.total}. ` +
        `Transacción: ${resultado.transaccion}`,
    );

    document.getElementById("btn-actualizar-facturas").click();
    panelCreacion.close();
  } catch (error) {
    console.error(error);
    mostrarMensajeFactura(error.message, true);
  } finally {
    cargandoFactura = false;
    botonGuardar.disabled = false;
  }
}

document.getElementById("factura-buscar-btn").addEventListener("click", () => {
  buscarCancionesFactura().catch(console.error);
});

buscarFactura.addEventListener("keydown", (evento) => {
  if (evento.key === "Enter") {
    evento.preventDefault();
    buscarCancionesFactura().catch(console.error);
  }
});

document
  .getElementById("form-nueva-factura")
  .addEventListener("submit", (evento) => {
    guardarNuevaFactura(evento).catch(console.error);
  });

document.addEventListener("chinook:sesion", () => {
  if (!esAdministrador()) return;
  cargarClientesFactura().catch((error) => {
    console.error(error);
    mostrarMensajeFactura(error.status === 429 ? error.message : "No se pudieron cargar los clientes.", true);
  });
});


