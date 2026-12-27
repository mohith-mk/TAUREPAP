# Research Paper Repository

## Run
1. Install Node.js 18+ and MongoDB (local or Atlas).
2. `npm install`
3. Copy `.env.example` to `.env` and change the secret and admin password.
4. `npm start`, then open http://localhost:3000

## Roles
- Admin: manages faculty, admins and their powers, and all papers.
- Faculty: views and downloads all papers; adds, edits and deletes only their own, as their powers allow.

## CSV import
Header row: title,authors,journal,year,keywords,doi,ownerEmail
`title` is required. `ownerEmail` is used only for admins. CSV carries paper details, not PDFs.
Upload a PDF afterwards with Edit (PDF limit 10 MB).

## Before going live
Back up the database regularly and keep `.env` out of GitHub.

## Deploy on Render
1. Create a MongoDB Atlas cluster, a database user, and allow network access for Render
   (its outbound IP ranges from the Render dashboard, or 0.0.0.0/0 with a strong password).
2. Push this folder to GitHub so that `render.yaml` is at the repository root.
3. In Render choose New > Blueprint and select the repository.
4. Enter MONGO_URI (include the database name `research_portal`), ADMIN_EMAIL and ADMIN_PASSWORD.
5. Deploy, open the service URL and sign in.

On the free plan the service sleeps when idle, so the first visit afterwards is slow.
PDFs are stored in MongoDB, so they survive redeploys but count against the Atlas storage limit.
ADMIN_EMAIL and ADMIN_PASSWORD are used only when no admin exists yet.
