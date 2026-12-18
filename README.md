# Orbitdesk Support

Orbitdesk is a Supabase-backed support inbox with authenticated agent access, AI reply drafts, and customer-scoped Hindsight memory.

![Orbitdesk sign-in screen](./public/screenshot.png)

## Requirements

- Node.js 20 or newer
- A Supabase project using the existing `customers`, `conversations`, `messages`, and `notes` tables
- Groq and Hindsight API credentials

## Run locally

1. Install dependencies:

   ```sh
   npm.cmd install
   ```

2. If `.env` does not already exist, copy the template with `if (!(Test-Path .env)) { Copy-Item .env.example .env }`. Then set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `GROQ_API_KEY`, `HINDSIGHT_BASE_URL`, and `HINDSIGHT_API_KEY` without overwriting existing credentials. For local use, keep `APP_ORIGIN=http://localhost:3000`.
3. Review existing RLS policies before running [`supabase/migrations/202612180001_support_agents_and_categories.sql`](./supabase/migrations/202612180001_support_agents_and_categories.sql) in the Supabase SQL editor. The migration stops if it finds policies outside its own names, so existing access rules can be reconciled instead of silently deleted. It enables RLS, adds single-workspace support-agent policies, AI category fields, and a message lookup index.
4. Create an agent in Supabase Auth and set the trusted `app_metadata` field to `{"role":"support_agent"}`. Do not set this role in user-editable metadata. Configure the Supabase Auth site URL for `http://localhost:3000`.
5. Enable Realtime for the `public.messages` table in the Supabase publication settings.
6. Start the server:

   ```sh
   npm.cmd start
   ```

7. Open [http://localhost:3000](http://localhost:3000), then sign in with the support-agent account.

Run the API and validation tests with:

```sh
npm.cmd test
```

The browser uses the Supabase publishable key, which is intentionally public. Keep Groq and Hindsight credentials only in environment variables. Never commit `.env` files or `node_modules`. If a Groq or Hindsight secret was shared or uploaded, rotate it with its provider.

## Security and data behavior

- API requests require a Supabase access token and a trusted `app_metadata.role` of `support_agent`.
- The server uses the authenticated token and RLS to look up a conversation and derives its customer ID from that row. The browser cannot choose another customer's memory bank.
- Only saved agent replies can be retained. Hindsight uses the saved message ID as a stable document ID so retries replace rather than duplicate that interaction.
- Customer messages and recalled memories are untrusted model context. AI replies are drafts; sending them remains an explicit agent action.
- The first generated draft classifies and persists conversation category, sentiment, and urgency for the activity view and customer context.
- Local storage contains only inbox filter and suggestion-tone preferences. Conversation records, messages, and notes are stored in Supabase.
- Order details are shown only when an order integration is configured; the dashboard does not invent order facts.

The included RLS policies grant access to support agents in this single workspace. If this deployment serves multiple organizations, add an organization membership relationship and scope every policy and conversation lookup by organization before onboarding multiple tenants.

## Deploy to Render

1. Create a **Web Service** connected to this repository. Leave the root directory blank.
2. Use **Node** as the runtime, `npm ci` as the build command, and `npm start` as the start command.
3. Add the environment variables from `.env.example` in Render. Set `APP_ORIGIN` to the exact public origin, for example `https://your-service.onrender.com` (no trailing slash). Set the live Supabase project URL and publishable/anon key, plus the Groq and Hindsight credentials.
4. Set Render's health check path to `/api/health`.
5. Run the Supabase migration, configure the production Auth site URL, create/assign support-agent roles, and enable Realtime for `public.messages`.
6. After attaching a custom domain, update `APP_ORIGIN` to that exact HTTPS origin and redeploy.

The app serves its frontend from `public/`; API and static content share the same origin. Do not add a Supabase service-role key to Render unless a future server-only feature specifically requires it.
