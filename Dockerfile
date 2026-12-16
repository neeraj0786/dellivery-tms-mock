FROM node:22-slim
WORKDIR /app
COPY . .
RUN mkdir -p /data
ENV DB=/data/tms.db PORT=8080
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
