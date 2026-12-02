FROM apify/actor-node:22 AS builder

COPY --chown=myuser:myuser package*.json tsconfig.json ./
RUN npm install --include=dev --no-audit --no-fund

COPY --chown=myuser:myuser src ./src
COPY --chown=myuser:myuser test ./test
RUN npm run build

FROM apify/actor-node:22

COPY --chown=myuser:myuser package*.json ./
RUN npm install --omit=dev --omit=optional --no-audit --no-fund \
    && echo "Installed NPM packages:" \
    && (npm list --omit=dev --all || true)

COPY --chown=myuser:myuser --from=builder /usr/src/app/dist ./dist
COPY --chown=myuser:myuser .actor ./.actor
COPY --chown=myuser:myuser README.md ./README.md

CMD ["npm", "start"]
