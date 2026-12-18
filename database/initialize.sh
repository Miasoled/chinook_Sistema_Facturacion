#!/bin/sh
set -eu

state=$(psql --host=postgres --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" --no-password --tuples-only --no-align <<'SQL'
SELECT CASE
  WHEN to_regclass('public."Customer"') IS NULL
   AND to_regclass('public."Track"') IS NULL
   AND to_regclass('public."Invoice"') IS NULL
   AND to_regclass('public."InvoiceLine"') IS NULL THEN 'empty'
  WHEN to_regclass('public."Customer"') IS NOT NULL
   AND to_regclass('public."Track"') IS NOT NULL
   AND to_regclass('public."Invoice"') IS NOT NULL
   AND to_regclass('public."InvoiceLine"') IS NOT NULL THEN 'ready'
  ELSE 'partial'
END;
SQL
)

case "$state" in
  empty)
    echo "Restoring the Chinook PostgreSQL schema and seed data."
    psql --host=postgres --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" --no-password --set=ON_ERROR_STOP=1 --file=/init/chinook.sql
    ;;
  ready)
    echo "Chinook tables already exist; preserving the database contents."
    ;;
  *)
    echo "Database is partially initialized; refusing to overwrite existing data." >&2
    exit 1
    ;;
esac

echo "Applying invoice identifier sequences."
psql --host=postgres --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" --no-password --set=ON_ERROR_STOP=1 --file=/init/001_facturacion_secuencias.sql

echo "Applying invoice payments table."
psql --host=postgres --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" --no-password --set=ON_ERROR_STOP=1 --file=/init/002_facturacion_pagos.sql

echo "Applying invoice consistency constraints."
psql --host=postgres --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" --no-password --set=ON_ERROR_STOP=1 --file=/init/003_facturacion_restricciones.sql

echo "Correcting customer names with special characters."
psql --host=postgres --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" --no-password --set=ON_ERROR_STOP=1 --file=/init/004_customer_names.sql

echo "Applying application users table."
psql --host=postgres --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" --no-password --set=ON_ERROR_STOP=1 --file=/init/005_auth_users.sql

echo "Applying external identity and token revocation tables."
psql --host=postgres --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" --no-password --set=ON_ERROR_STOP=1 --file=/init/006_oauth_identities.sql
