# ---------- Sunski Auto: app image ----------
FROM node:22-alpine

# All app files live here, and every command below runs from here.
# This is also the folder dotenv searches for a .env file.
WORKDIR /home/app

# 1) Install libraries first (cached until package*.json changes)
COPY package*.json ./
RUN npm ci --omit=dev

# 2) Copy the app code (.dockerignore decides what is left out)
COPY . .

# 3) Run as the built-in non-root "node" user
RUN chown -R node:node /home/app
USER node

ENV NODE_ENV=production
EXPOSE 3000

# Same as "npm start", run directly
CMD ["node", "server.js"]