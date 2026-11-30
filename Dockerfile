# ── Stage 1: Build ─────────────────────────────────────────────────────────────
FROM node:22-alpine AS builder

WORKDIR /app

# Cài dumb-init để handle process signals đúng (tránh zombie processes)
RUN apk add --no-cache dumb-init

COPY package*.json ./
COPY prisma ./prisma/
COPY tsconfig*.json nest-cli.json ./
COPY src ./src/

RUN npm ci --only=production --ignore-scripts
# Tách riêng devDeps để build
RUN npm ci
RUN npx prisma generate
RUN npm run build

# ── Stage 2: Production ─────────────────────────────────────────────────────────
FROM node:22-alpine AS production

WORKDIR /app

RUN apk add --no-cache dumb-init

ENV NODE_ENV=production
ENV PORT=3000

# Copy production node_modules + generated prisma client
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/dist ./dist
# The build also compiles prisma/seed.ts (it carries the demo accounts' password)
# and prisma/data into dist/prisma. Nothing at runtime imports them, so they stay
# out of the production image; only the schema and the migrations are needed for
# `prisma migrate deploy`.
RUN rm -rf ./dist/prisma
COPY --from=builder /app/prisma/schema.prisma ./prisma/schema.prisma
COPY --from=builder /app/prisma/migrations ./prisma/migrations

# Copy migration/startup entrypoint
COPY scripts/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 3000

# dumb-init làm PID 1 → forward signals đúng cách
ENTRYPOINT ["dumb-init", "--"]
CMD ["/entrypoint.sh"]
