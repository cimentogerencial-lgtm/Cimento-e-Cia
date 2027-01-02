FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8780
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-fund --no-audit
COPY backend/*.js ./backend/
COPY frontend/ ./frontend/
COPY scripts/lib/environment.cjs ./scripts/lib/
COPY supabase/functions/_shared/*.mjs ./supabase/functions/_shared/
COPY backend/api/*.js ./backend/api/
COPY backend/routes/*.js ./backend/routes/
USER node
EXPOSE 8780
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "backend/server.js"]
