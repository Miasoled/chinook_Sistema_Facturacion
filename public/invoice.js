const tablaFacturas = document.getElementById("tabla-facturas");
const conteoFacturas = document.getElementById("conteo-facturas");
const totalFacturas = document.getElementById("total-facturas");
const mensajeFacturas = document.getElementById("mensaje-facturas");

const paginaFacturasTexto = document.getElementById("facturas-pagina");
const botonAnteriorFacturas = document.getElementById("facturas-anterior");
const botonSiguienteFacturas = document.getElementById("facturas-siguiente");

const panelDetalle = document.getElementById("panel-detalle-factura");
const tablaDetalle = document.getElementById("tabla-detalle-factura");
const mensajeDetalle = document.getElementById("mensaje-detalle");
const botonSimularCobro = document.getElementById("btn-simular-cobro");

let paginaActualFacturas = 1;
let totalPaginasFacturas = 1;
let solicitudFacturas = 0;
let solicitudDetalle = 0;
let facturasCargadas = false;
let facturaAbierta = null;
let operacionEnCurso = false;

// Formato de importes y fechas
function formatearMonedaFactura(valor) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(Number(valor));
}

function formatearFechaFactura(fecha) {
  const valor = new Date(fecha);

  if (Number.isNaN(valor.getTime())) {
    return "Fecha no disponible";
  }

  return valor.toLocaleDateString("es-EC", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "UTC",
  });
}

// Crear elementos de tabla de manera segura
function crearCeldaFactura(fila, contenido) {
  const celda = document.createElement("td");
  celda.textContent = String(contenido ?? "");
  fila.appendChild(celda);
  return celda;
}

function mostrarFilaMensaje(tabla, mensaje, columnas) {
  tabla.replaceChildren();

  const fila = document.createElement("tr");
  const celda = crearCeldaFactura(fila, mensaje);

  celda.colSpan = columnas;
  tabla.appendChild(fila);
}

function mostrarMensajeOperacion(texto, error = false) {
  mensajeFacturas.textContent = texto;
  mensajeFacturas.classList.toggle("error", error);
}

function actualizarPaginacionFacturas() {
  paginaFacturasTexto.textContent = `Página ${paginaActualFacturas} de ${totalPaginasFacturas}`;

  botonAnteriorFacturas.disabled = paginaActualFacturas <= 1;
  botonSiguienteFacturas.disabled =
    paginaActualFacturas >= totalPaginasFacturas;
}

// Construir botones de las acciones
function crearBoton(texto, clase, accion) {
  const boton = document.createElement("button");

  boton.type = "button";
  boton.className = clase;
  boton.textContent = texto;
  boton.addEventListener("click", accion);

  return boton;
}

// Mostrar historial de facturas
function mostrarFacturas(facturas) {
  tablaFacturas.replaceChildren();

  if (facturas.length === 0) {
    mostrarFilaMensaje(tablaFacturas, "No existen facturas registradas.", 8);
    return;
  }

  const fragmento = document.createDocumentFragment();

  facturas.forEach((factura) => {
    const fila = document.createElement("tr");

    crearCeldaFactura(fila, `#${factura.InvoiceId}`);

    crearCeldaFactura(fila, `${factura.FirstName} ${factura.LastName}`);

    crearCeldaFactura(fila, formatearFechaFactura(factura.InvoiceDate));

    crearCeldaFactura(fila, factura.BillingCountry);
    crearCeldaFactura(fila, factura.CantidadDetalles);

    crearCeldaFactura(fila, formatearMonedaFactura(factura.Total));
    crearCeldaFactura(fila, factura.Pagada ? "Cobrada" : "Pendiente");

    const celdaAcciones = document.createElement("td");
    const acciones = document.createElement("div");
    acciones.className = "acciones-factura";

    acciones.appendChild(
      crearBoton("Ver detalle", "btn-secondary", () => {
        consultarDetalleFactura(factura.InvoiceId).catch(console.error);
      }),
    );

    // El servidor decide si es editable: no histórica y sin cobro registrado
    if (esAdministrador() && factura.Editable) {
      acciones.appendChild(
        crearBoton("Editar", "btn-primary", () => {
          consultarDetalleFactura(factura.InvoiceId, true).catch(console.error);
        }),
      );

      acciones.appendChild(
        crearBoton("Eliminar", "btn-danger", () => {
          eliminarFacturaVisual(factura.InvoiceId).catch(console.error);
        }),
      );
    }

    celdaAcciones.appendChild(acciones);
    fila.appendChild(celdaAcciones);
    fragmento.appendChild(fila);
  });

  tablaFacturas.appendChild(fragmento);
}

// Obtener el historial desde PostgreSQL
async function cargarFacturas() {
  const numeroSolicitud = ++solicitudFacturas;

  mostrarMensajeOperacion("Consultando facturas...");
  botonAnteriorFacturas.disabled = true;
  botonSiguienteFacturas.disabled = true;

  try {
    const respuesta = await solicitarApi(
      `/api/facturas?pagina=${paginaActualFacturas}`,
    );

    if (!respuesta.ok) throw await leerErrorApi(respuesta);

    const datos = await respuesta.json();

    if (!Array.isArray(datos.facturas)) {
      throw new TypeError("La respuesta no contiene una lista válida");
    }

    if (numeroSolicitud !== solicitudFacturas) {
      return;
    }

    paginaActualFacturas = datos.pagina;
    totalPaginasFacturas = datos.totalPaginas;

    mostrarFacturas(datos.facturas);

    conteoFacturas.textContent = `${datos.total} facturas registradas`;
    totalFacturas.textContent = new Intl.NumberFormat("es-EC").format(datos.total);

    mostrarMensajeOperacion("");
    actualizarPaginacionFacturas();
  } catch (error) {
    if (numeroSolicitud !== solicitudFacturas) {
      return;
    }

    console.error("Error al consultar facturas:", error);

    mostrarFilaMensaje(
      tablaFacturas,
      "No se pudieron recuperar las facturas.",
      8,
    );

    conteoFacturas.textContent = "Consulta no disponible";
    totalFacturas.textContent = "--";

    mostrarMensajeOperacion(error.status === 429 ? error.message : "Error al consultar las facturas.", true);

    botonAnteriorFacturas.disabled = true;
    botonSiguienteFacturas.disabled = true;
  }
}

// Construir detalle de una factura
function mostrarDetalleFactura(datos, modoEdicion = false) {
  const factura = datos.factura;
  modoEdicion = esAdministrador() && modoEdicion;

  facturaAbierta = factura.InvoiceId;
  botonSimularCobro.hidden = !esAdministrador() || modoEdicion || factura.Pagada;

  document.getElementById("detalle-pago").textContent = factura.Pagada
    ? `Cobrada el ${formatearFechaFactura(factura.FechaPago)}. Referencia: ${factura.ReferenciaPago}`
    : "Pendiente de cobro";

  document.getElementById("detalle-titulo").textContent = modoEdicion
    ? `Editar factura N.º ${factura.InvoiceId}`
    : `Detalle de factura N.º ${factura.InvoiceId}`;

  document.getElementById("detalle-cliente").textContent =
    `Cliente: ${factura.FirstName} ${factura.LastName}`;

  document.getElementById("detalle-fecha").textContent =
    `Fecha: ${formatearFechaFactura(factura.InvoiceDate)}`;

  document.getElementById("detalle-total").textContent = formatearMonedaFactura(
    factura.Total,
  );

  tablaDetalle.replaceChildren();

  const fragmento = document.createDocumentFragment();

  datos.detalles.forEach((detalle) => {
    const fila = document.createElement("tr");

    crearCeldaFactura(fila, detalle.TrackId);
    crearCeldaFactura(fila, detalle.Cancion);

    crearCeldaFactura(fila, formatearMonedaFactura(detalle.UnitPrice));

    const celdaCantidad = document.createElement("td");

    if (modoEdicion && factura.Editable) {
      const entrada = document.createElement("input");

      entrada.type = "number";
      entrada.min = "1";
      entrada.max = "10";
      entrada.step = "1";
      entrada.value = String(detalle.Quantity);
      entrada.className = "cantidad-factura";
      entrada.setAttribute("aria-label", `Cantidad de ${detalle.Cancion}`);

      const controlCantidad = document.createElement("div");
      controlCantidad.className = "control-cantidad-factura";
      controlCantidad.appendChild(entrada);

      const botonGuardar = crearBoton("", "btn-primary btn-guardar-cantidad", () => {
        actualizarDetalleVisual(
          factura.InvoiceId,
          detalle.InvoiceLineId,
          entrada.value,
        ).catch(console.error);
      });
      botonGuardar.setAttribute("aria-label", "Guardar cantidad");
      botonGuardar.title = "Guardar cantidad";

      const iconoGuardar = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      iconoGuardar.setAttribute("viewBox", "0 0 24 24");
      iconoGuardar.setAttribute("aria-hidden", "true");
      iconoGuardar.innerHTML = '<path d="M17 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7l-4-4Zm-5 16a3 3 0 1 1 0-6 3 3 0 0 1 0 6Zm3-10H6V5h9v4Z"/>';
      botonGuardar.appendChild(iconoGuardar);

      controlCantidad.appendChild(botonGuardar);
      celdaCantidad.appendChild(controlCantidad);
    } else {
      celdaCantidad.textContent = String(detalle.Quantity);
    }

    fila.appendChild(celdaCantidad);

    crearCeldaFactura(fila, formatearMonedaFactura(detalle.Subtotal));

    fragmento.appendChild(fila);
  });

  tablaDetalle.appendChild(fragmento);
}

async function simularCobroFactura() {
  if (!facturaAbierta || operacionEnCurso) return;
  const invoiceId = facturaAbierta;
  operacionEnCurso = true;
  botonSimularCobro.disabled = true;
  mensajeDetalle.textContent = "Cobrando mediante el proveedor de pagos...";
  mensajeDetalle.classList.remove("error");
  try {
    const response = await solicitarApi(`/api/facturas/${invoiceId}/pago`, { method: "POST" });
    if (!response.ok) throw await leerErrorApi(response, "No se pudo cobrar la factura");
    const data = await response.json();
    await consultarDetalleFactura(invoiceId);
    await cargarFacturas();
    mensajeDetalle.textContent =
      `Cobro aprobado y registrado. Referencia: ${data.resultado.pago.codigo}. ` +
      `Monto: ${formatearMonedaFactura(data.resultado.monto)}. ` +
      `Transacción: ${data.resultado.transaccion}.`;
  } catch (error) {
    mensajeDetalle.textContent = error.message;
    mensajeDetalle.classList.add("error");
  } finally {
    operacionEnCurso = false;
    botonSimularCobro.disabled = false;
  }
}

botonSimularCobro.addEventListener("click", () => {
  simularCobroFactura().catch(console.error);
});

// Consultar una factura y mostrar sus canciones
async function consultarDetalleFactura(id, modoEdicion = false) {
  const numeroSolicitud = ++solicitudDetalle;

  if (!panelDetalle.open) panelDetalle.showModal();
  mensajeDetalle.textContent = "Consultando detalle...";
  mensajeDetalle.classList.remove("error");

  mostrarFilaMensaje(tablaDetalle, "Cargando canciones...", 5);

  panelDetalle.scrollIntoView({
    behavior: "smooth",
    block: "start",
  });

  try {
    const respuesta = await solicitarApi(`/api/facturas/${id}`);

    if (!respuesta.ok) throw await leerErrorApi(respuesta);

    const datos = await respuesta.json();

    if (!datos.factura || !Array.isArray(datos.detalles)) {
      throw new TypeError("La respuesta de detalle no es válida");
    }

    if (numeroSolicitud !== solicitudDetalle) {
      return;
    }

    mostrarDetalleFactura(datos, modoEdicion);
    mensajeDetalle.textContent = "";
  } catch (error) {
    if (numeroSolicitud !== solicitudDetalle) {
      return;
    }

    console.error("Error al consultar detalle:", error);

    mostrarFilaMensaje(tablaDetalle, "No fue posible consultar el detalle.", 5);

    mensajeDetalle.textContent = error.status === 429 ? error.message : "No se pudo recuperar la factura.";

    mensajeDetalle.classList.add("error");
  }
}

// Actualizar una cantidad desde la interfaz
async function actualizarDetalleVisual(facturaId, detalleId, cantidadValor) {
  if (operacionEnCurso) {
    return;
  }

  const cantidad = Number(cantidadValor);

  if (!Number.isSafeInteger(cantidad) || cantidad < 1 || cantidad > 10) {
    mensajeDetalle.textContent = "La cantidad debe estar entre 1 y 10.";

    mensajeDetalle.classList.add("error");
    return;
  }

  operacionEnCurso = true;
  mensajeDetalle.textContent = "Actualizando factura...";
  mensajeDetalle.classList.remove("error");

  try {
    const respuesta = await solicitarApi(`/api/facturas/${facturaId}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        detalleId,
        cantidad,
      }),
    });

    if (!respuesta.ok) throw await leerErrorApi(respuesta, "No se pudo actualizar");
    const resultado = await respuesta.json();

    await consultarDetalleFactura(facturaId, true);
    await cargarFacturas();

    mensajeDetalle.textContent =
      `Factura ${facturaId} actualizada. ` +
      `Total: ${formatearMonedaFactura(resultado.resultado.total)}. ` +
      `Transacción: COMMIT`;

    mensajeDetalle.classList.remove("error");
  } catch (error) {
    console.error("Error al actualizar:", error);
    mensajeDetalle.textContent = error.message;
    mensajeDetalle.classList.add("error");
  } finally {
    operacionEnCurso = false;
  }
}

function confirmarEliminacionFactura(facturaId) {
  return new Promise((resolve) => {
    const dialogo = document.createElement("dialog");
    dialogo.className = "confirm-dialog";
    dialogo.setAttribute("aria-labelledby", "titulo-confirmacion-factura");
    dialogo.innerHTML = `
      <p class="eyebrow">Confirmación</p>
      <h2 id="titulo-confirmacion-factura"></h2>
      <p>Se eliminarán la factura y sus detalles. Esta acción no se puede deshacer.</p>
      <div class="acid-acciones">
        <button type="button" class="btn-secondary" data-cancelar>Cancelar</button>
        <button type="button" class="btn-danger" data-confirmar>Eliminar factura</button>
      </div>
    `;
    dialogo.querySelector("#titulo-confirmacion-factura").textContent = `Eliminar factura #${facturaId}`;
    document.body.append(dialogo);

    const finalizar = (confirmado) => {
      dialogo.close();
      dialogo.remove();
      resolve(confirmado);
    };

    dialogo.querySelector("[data-cancelar]").addEventListener("click", () => finalizar(false));
    dialogo.querySelector("[data-confirmar]").addEventListener("click", () => finalizar(true));
    dialogo.addEventListener("cancel", (evento) => {
      evento.preventDefault();
      finalizar(false);
    });
    dialogo.showModal();
  });
}
// Eliminar una factura desde la interfaz
async function eliminarFacturaVisual(facturaId) {
  if (operacionEnCurso) {
    return;
  }

  if (!(await confirmarEliminacionFactura(facturaId))) return;

  operacionEnCurso = true;
  mostrarMensajeOperacion("Eliminando factura...");

  try {
    const respuesta = await solicitarApi(`/api/facturas/${facturaId}`, {
      method: "DELETE",
    });

    if (!respuesta.ok) throw await leerErrorApi(respuesta, "No se pudo eliminar");
    const resultado = await respuesta.json();

    if (facturaAbierta === facturaId) {
      solicitudDetalle += 1;
      facturaAbierta = null;
      if (panelDetalle.open) panelDetalle.close();
    }

    // Actualizar la lista después de eliminar
    await cargarFacturas();

    mostrarMensajeOperacion(
      `Factura ${facturaId} eliminada correctamente. ` +
        `Detalles eliminados: ${resultado.detallesEliminados}. ` +
        `Transacción: COMMIT`,
    );
  } catch (error) {
    console.error("Error al eliminar:", error);
    mostrarMensajeOperacion(error.message, true);
  } finally {
    operacionEnCurso = false;
  }
}

// Botón para actualizar el historial
document
  .getElementById("btn-actualizar-facturas")
  .addEventListener("click", () => {
    cargarFacturas().catch(console.error);
  });

// Paginación
botonAnteriorFacturas.addEventListener("click", () => {
  if (paginaActualFacturas > 1) {
    paginaActualFacturas -= 1;
    cargarFacturas().catch(console.error);
  }
});

botonSiguienteFacturas.addEventListener("click", () => {
  if (paginaActualFacturas < totalPaginasFacturas) {
    paginaActualFacturas += 1;
    cargarFacturas().catch(console.error);
  }
});

// Cerrar panel de detalle
document.getElementById("btn-cerrar-detalle").addEventListener("click", () => {
  solicitudDetalle += 1;
  facturaAbierta = null;
  if (panelDetalle.open) panelDetalle.close();
});

// Primera consulta al ingresar a Facturación
document
  .querySelector('[data-section="facturas"]')
  .addEventListener("click", () => {
    if (!facturasCargadas) {
      facturasCargadas = true;
      cargarFacturas().catch(console.error);
    }
  });

// Cargar el resumen de facturas para el panel de inicio.
facturasCargadas = true;
document.addEventListener("chinook:sesion", () => cargarFacturas().catch(console.error));


