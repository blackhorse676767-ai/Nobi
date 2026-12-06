FROM node:22-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm install

COPY . .
RUN npm run build

RUN mkdir -p /app/data/uploads && chmod -R 777 /app/data && chmod -R a+rX /app

ENV NODE_ENV=production
ENV PORT=7860

EXPOSE 7860

CMD ["node", "server.ts"]
