FROM oven/bun:1.5.0

WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
COPY tsconfig.json ./
COPY bun.lock ./
COPY src ./src
COPY migrations ./migrations

RUN bun install --frozen-lockfile --production
ENV PORT=3000
EXPOSE 3000/tcp
RUN chown -R bun:bun ./src/public/js
USER bun

ENTRYPOINT [ "bun", "run", "./src/app.ts" ]
