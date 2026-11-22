const { ServiceUnavailableError, DomainError } = require("../domain/errors");
const { requireContract } = require("../domain/contracts");

// Circuit Breaker: decorador del PaymentGateway. Expone el mismo método pay()
// que el Adapter, por lo que ambos son intercambiables para el servicio de cobro (LSP).
class CircuitBreaker {
  constructor(servicio, opciones = {}) {
    this.servicio = requireContract("CircuitBreaker", "PaymentGateway", servicio);
    this.umbral = opciones.umbral ?? 3;
    this.tiempoRecuperacion = opciones.tiempoRecuperacion ?? 5000;

    this.estado = "CLOSED";
    this.fallos = 0;
    this.abiertoDesde = null;
    this.pruebaEnCurso = false;
    this.historial = [];

    this.registrar("Circuit Breaker iniciado correctamente");
  }

  registrar(mensaje) {
    this.historial.unshift({
      fecha: new Date().toISOString(),
      estado: this.estado,
      mensaje,
    });

    if (this.historial.length > 50) {
      this.historial.length = 50;
    }
  }

  abrir() {
    this.estado = "OPEN";
    this.abiertoDesde = Date.now();

    this.registrar("Circuito OPEN: proveedor con fallos");
  }

  cerrar() {
    this.estado = "CLOSED";
    this.fallos = 0;
    this.abiertoDesde = null;

    this.registrar("Circuito CLOSED: proveedor recuperado");
  }

  actualizarEstado() {
    if (
      this.estado === "OPEN" &&
      this.abiertoDesde !== null &&
      Date.now() - this.abiertoDesde >= this.tiempoRecuperacion
    ) {
      this.estado = "HALF-OPEN";

      this.registrar("Circuito HALF-OPEN: disponible para una prueba");
    }
  }

  obtenerEstado() {
    this.actualizarEstado();

    return {
      estado: this.estado,
      fallos: this.fallos,
      umbral: this.umbral,
      tiempoRecuperacion: this.tiempoRecuperacion,
      pruebaEnCurso: this.pruebaEnCurso,
      historial: [...this.historial],
    };
  }

  async pay(amount, context) {
    this.actualizarEstado();

    if (this.estado === "OPEN") {
      this.registrar("Solicitud bloqueada sin llamar al proveedor");

      throw new ServiceUnavailableError("Circuit Breaker OPEN: proveedor de pagos suspendido temporalmente");
    }

    const esPrueba = this.estado === "HALF-OPEN";

    if (esPrueba) {
      if (this.pruebaEnCurso) {
        throw new ServiceUnavailableError("Circuit Breaker HALF-OPEN: ya existe una prueba en ejecución");
      }

      this.pruebaEnCurso = true;
    }

    try {
      const resultado = await this.servicio.pay(amount, context);

      if (esPrueba) {
        this.cerrar();
      } else {
        this.fallos = 0;

        this.registrar("Solicitud aprobada con Circuit Breaker CLOSED");
      }

      return resultado;
    } catch (error) {
      // Los errores de validación no indican que el proveedor esté caído.
      if (error instanceof DomainError && !(error instanceof ServiceUnavailableError)) throw error;

      this.fallos += 1;

      if (esPrueba || this.fallos >= this.umbral) {
        this.abrir();
      } else {
        this.registrar(`Fallo ${this.fallos} de ${this.umbral}`);
      }

      throw error;
    } finally {
      if (esPrueba) {
        this.pruebaEnCurso = false;
      }
    }
  }
}

module.exports = {
  CircuitBreaker,
};
