FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json requisition.js server.js http-server.mjs ./
USER 10001:10001
EXPOSE 8090
CMD ["node", "http-server.mjs"]
