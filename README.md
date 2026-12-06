# Free SmartMail — Bulk Email Sender & Tracking Platform

100% free, open-source bulk email sender and Mailtrack-style analytics dashboard powered by React, Express, PostgreSQL / SQLite, SheetJS, and the Gmail API.

## 1. Architecture & Free-Tier Limits
- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Lucide Icons
- **Backend**: Node.js (v22+), Express, Multer, SheetJS (`xlsx`)
- **Database**:
  - **Vercel / Serverless**: PostgreSQL (`pg`) via **Neon Serverless Postgres** or **Supabase** (automatically active when `POSTGRES_URL` or `DATABASE_URL` is set)
  - **Local Dev / Node Host**: Embedded SQLite (`./data/smartmail.db`, WAL mode)
- **Authentication & Email Transport**: Firebase Google OAuth 2.0 + Gmail API (`gmail.send`, `gmail.readonly`)
- **Free-Tier Limits**:
  - **Campaign Recipient Cap**: Up to 100 unique recipients per campaign (individualized `To:` delivery; no CC/BCC leaks).
  - **Gmail Sending Quotas**: Standard free `@gmail.com` accounts allow ~500 recipients per rolling 24-hour window (Google Workspace allows ~2,000/day).
  - **Attachments**: Up to 4 MB per file on Vercel serverless (10 MB locally), and up to 18 MB total across multiple files per campaign (within Gmail's 25 MB encoded MIME ceiling).
  - **Tracking Accuracy**: Open tracking uses a 1×1 GIF pixel and click tracking uses HMAC-signed redirect URLs. Apple Mail Privacy Protection, Gmail's image proxy, Outlook, and security scanners may block or preload pixels, so open metrics are directional estimates.

## 2. Deploy 100% Free on Vercel (No Credit Card Required)
1. **Push to GitHub**: Click the GitHub / Push button in AI Studio to push this repository to your GitHub account.
2. **Import on Vercel**: Open [vercel.com](https://vercel.com) on mobile or desktop, sign in with **Continue with GitHub** (Hobby plan — no credit card required), click **Add New → Project**, select your repository, and click **Deploy**.
3. **Add Free Postgres Database (No Credit Card)**:
   - Open your new project in the Vercel Dashboard → **Storage** tab → **Create Database** → select **Neon (Serverless Postgres)** → choose the **Free** plan and connect it to your project.
   - Vercel automatically adds `POSTGRES_URL` / `DATABASE_URL` to your project environment variables.
   - Click **Deployments → Redeploy** on the latest deployment so the live app picks up `POSTGRES_URL`.
4. **Authorize Your Vercel Domain in Firebase**:
   - Open Firebase Console (`gen-lang-client-0061932200`) → **Authentication → Settings → Authorized domains** → click **Add domain** and enter your `your-app-name.vercel.app` domain.
5. **Test Live Tracking**: Open your `https://your-app-name.vercel.app` link on phone or desktop, sign in with Google, send a test campaign, open the email, and click **Refresh** in **Tracking Analytics**.

## 3. Environment Variables (`.env.example`)
- `POSTGRES_URL`: PostgreSQL connection string (injected automatically when connecting Neon/Supabase in Vercel; leave empty locally to use SQLite).
- `APP_URL`: Optional override for public HTTPS URL (Vercel automatically uses `VERCEL_PROJECT_PRODUCTION_URL` / request host if omitted).
- `PORT`: Local server port (defaults to `3000`).
- `TRACKING_SIGNING_SECRET` *(optional)*: HMAC secret for signing redirect tracking URLs (auto-generated and stored in `app_meta` if omitted).

## 4. Installation & Running Locally
```bash
npm install
npm run dev
```
For production Node server:
```bash
npm run build
NODE_ENV=production npm start
```
