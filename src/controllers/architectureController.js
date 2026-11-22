const { listBindings } = require("../domain/contracts");

function publicMethods(instance) {
  const proto = Object.getPrototypeOf(instance);
  return Object.getOwnPropertyNames(proto).filter(name => name !== "constructor" && typeof proto[name] === "function");
}

// SOLID con evidencia obtenida en tiempo de ejecución de los objetos que realmente
// atienden las peticiones (los mismos que se construyen en container.js).
function createArchitectureController({ components, notificationService, observer }) {
  return function consultarSolid(req, res) {
    const bindings = listBindings();
    const reporte = notificationService.report();
    const gateways = [...new Set(bindings.filter(b => b.contrato === "PaymentGateway").map(b => b.implementacion))];
    const contracts = [...new Map(bindings.map(b => [b.contrato, b.metodos])).entries()];

    const principios = [
      {
        codigo: "SRP", nombre: "Responsabilidad Única",
        aplicacion: "Cada componente tiene una sola razón de cambio: HTTP, caso de uso, persistencia, integración o notificación.",
        evidencia: Object.entries(components).map(([name, instance]) =>
          `${name} (${instance.constructor.name}): ${publicMethods(instance).join(", ")}`),
      },
      {
        codigo: "OCP", nombre: "Abierto/Cerrado",
        aplicacion: "Se agregan canales de notificación y suscriptores de eventos sin modificar los casos de uso.",
        evidencia: [
          `Notificadores registrados: ${notificationService.notifiers.map(n => n.constructor.name).join(", ")}`,
          ...observer.listSubscriptions().map(s => `${s.evento}: ${s.suscriptores} suscriptores`),
        ],
      },
      {
        codigo: "LSP", nombre: "Sustitución de Liskov",
        aplicacion: "CircuitBreaker y PaymentAdapter cumplen pay(); ConsoleNotifier y MemoryNotifier cumplen notify().",
        evidencia: [
          `Implementaciones de PaymentGateway en uso: ${gateways.join(", ")}`,
          `Canales de notificación observados: ${reporte.canales.join(", ") || "ninguno todavía"}`,
        ],
      },
      {
        codigo: "ISP", nombre: "Segregación de Interfaces",
        aplicacion: "Cada servicio depende de contratos pequeños, no de repositorios completos.",
        evidencia: contracts.map(([name, methods]) => `${name}: ${methods.join(", ")}`),
      },
      {
        codigo: "DIP", nombre: "Inversión de Dependencias",
        aplicacion: "Los servicios reciben sus dependencias por constructor y verifican el contrato; PostgreSQL y HTTP se conectan en container.js.",
        evidencia: bindings.map(b => `${b.consumidor} → ${b.contrato} ← ${b.implementacion}`),
      },
    ];

    return res.status(200).json({ mensaje: "Principios SOLID verificados en la arquitectura", principios, reporte });
  };
}

module.exports = { createArchitectureController };
