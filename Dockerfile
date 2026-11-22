
FROM node:24-alpine

WORKDIR /app

# Copiar dependencias
COPY package.json package-lock.json ./

# Instalar dependencias
RUN npm ci --omit=dev

# Copiar backend y frontend
COPY server.js ./
COPY src/ ./src/
COPY public/ ./public/

# Asignar permisos
RUN chown -R node:node /app

# Ejecutar sin privilegios de root
USER node

EXPOSE 3000

CMD ["node", "server.js"]
