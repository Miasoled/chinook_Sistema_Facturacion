# Chinook · Sistema de facturación

Aplicación web para consultar el catálogo Chinook y gestionar facturas, sus detalles y pagos. El proyecto incluye una API REST en Node.js/Express, una base de datos PostgreSQL y un proveedor de pagos simulado para practicar transacciones y tolerancia a fallos.

## Funcionalidades

- Consulta de clientes y canciones de Chinook.
- Creación, consulta, actualización y eliminación de facturas.
- Registro de pagos mediante un proveedor simulado.
- Registro de auditoría y consulta del estado del proveedor.
- Ejercicios de atomicidad, consistencia, aislamiento y cobros concurrentes.
- Interfaz web servida por Express.

## Tecnologías

- Node.js 24 y Express 5
- PostgreSQL 16
- Docker Compose
- JavaScript, HTML y CSS

## Requisitos

- Docker Desktop con Docker Compose.
- Git, para clonar el repositorio.

## Instalación y ejecución

Clona el repositorio y entra en la carpeta:

```bash
git clone https://github.com/Miasoled/chinook_Sistema_Facturacion.git
cd chinook_Sistema_Facturacion
```

Crea el archivo local de configuración a partir del ejemplo:

```powershell
Copy-Item .env.example .env
```

En macOS o Linux:

```bash
cp .env.example .env
```

Edita `.env` y cambia `POSTGRES_PASSWORD` y `PGADMIN_DEFAULT_PASSWORD` por contraseñas propias. Luego inicia los servicios:

```bash
docker compose up --build
```

La primera ejecución restaura el esquema y los datos Chinook, y aplica las migraciones de facturación. La inicialización conserva los datos si las tablas principales ya existen. La aplicación espera a que la base de datos esté lista antes de iniciar.

Abre la aplicación en <http://localhost:3000>. pgAdmin está disponible en <http://localhost:5051>; usa el correo y la contraseña configurados en `.env`. Para conectarlo a PostgreSQL desde pgAdmin, usa el host `postgres` y el puerto `5432` dentro de la red de Docker.

Para detener los servicios:

```bash
docker compose down
```

Los datos de PostgreSQL se guardan en un volumen Docker y se conservan al detener los servicios. Para borrar también ese volumen y reiniciar la base de datos desde cero:

```bash
docker compose down --volumes
```

## API

La API está disponible bajo `/api` en `http://localhost:3000`.

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/api/health` | Estado de la aplicación |
| `GET` | `/api/configuracion` | Indica si las verificaciones están habilitadas |
| `GET` | `/api/clientes` | Lista clientes |
| `GET` | `/api/canciones` | Lista canciones |
| `GET` | `/api/facturas` | Lista facturas |
| `GET` | `/api/facturas/:id` | Consulta una factura y su detalle |
| `POST` | `/api/facturas` | Registra una factura |
| `PUT` | `/api/facturas/:id` | Actualiza el detalle de una factura |
| `DELETE` | `/api/facturas/:id` | Elimina una factura |
| `POST` | `/api/facturas/:id/pago` | Registra un pago para una factura |
| `GET` | `/api/pagos/estado` | Consulta el estado del proveedor de pagos |
| `GET` | `/api/auditoria` | Consulta eventos de auditoría |
| `GET` | `/api/arquitectura/solid` | Consulta información de la arquitectura SOLID |

Con `ENABLE_VERIFICATIONS=true` también se habilitan estas rutas de práctica:

- `POST /api/verificaciones/atomicidad`
- `POST /api/verificaciones/consistencia`
- `POST /api/verificaciones/aislamiento`
- `POST /api/verificaciones/cobro-concurrente`
- `POST /api/verificaciones/proveedor`

Las verificaciones crean y eliminan facturas temporales y pueden cambiar la disponibilidad del proveedor simulado. Úsalas en un entorno de práctica.

## Estructura del proyecto

```text
.
├── database/          # Esquema Chinook y scripts de facturación
├── external-service/  # Proveedor de pagos simulado
├── public/            # Interfaz web
├── scripts/           # Scripts auxiliares
├── src/
│   ├── controllers/   # Controladores HTTP
│   ├── domain/        # Reglas y contratos del dominio
│   ├── infrastructure/# Repositorios PostgreSQL e integraciones
│   ├── patterns/      # Patrones de diseño
│   └── services/      # Casos de uso y servicios
├── docker-compose.yml
└── server.js          # Servidor Express y rutas
```

## Configuración y seguridad

- `.env` contiene credenciales locales y está excluido por `.gitignore`. No lo publiques ni compartas sus contraseñas.
- `.env.example` es una plantilla; reemplaza sus valores de ejemplo antes de usar el sistema.
- El proveedor de pagos es simulado: no procesa transacciones reales.
- En Docker, la aplicación se publica solo en `127.0.0.1:3000` y pgAdmin en `127.0.0.1:5051`.
