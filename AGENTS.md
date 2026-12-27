# Research Paper Repository

Node.js (Express 5) + MongoDB (Mongoose). Plain HTML/JS front end, no build step.

- `server.js`: models, permissions and all API routes
- `public/index.html`: the whole front end
- `render.yaml`: Render deployment

## Commands
- `npm install`, then `npm start` (needs `.env`, see `.env.example`)
- `node --check server.js` for a syntax check

## Rules
- Designations: Assistant Professor, Associate Professor, Professor. Departments: SOT, SOHS, SOM, NURSING, AIMSR.
- Enforce permissions on the server. Faculty may change only their own papers.
- Escape all user text in the front end with `esc()`; escape search input used in regex with `rx()`.
- Never commit `.env` or secrets. Keep `package-lock.json` committed (Render runs `npm ci`).
- Do not store uploads on local disk; Render's filesystem is temporary.
