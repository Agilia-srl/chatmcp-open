# Node runs the TypeScript sources as they are: there is no build step.
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY . .
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 3000
CMD ["node", "src/index.ts"]
