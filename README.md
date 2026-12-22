# Case Discovery

A standalone web app. Users sign in with Salesforce in their browser, enter a case number, and get a discovery brief underneath. The brief covers satisfaction, the AE most in touch, the feature that wins the case, related prior cases, licenses, the pain point and solution, and discovery questions. Business model and a draft session email are included as collapsible sections.

- **Read-only.** The app only runs queries and never writes to Salesforce. The email is a draft and is never sent.
- **Per-user login.** Salesforce OAuth 2.0 Web Server flow with PKCE. Tokens stay in server memory. The browser only receives an HttpOnly session cookie.
- **No dependencies.** Node 18 or later. The Node that ships with the Salesforce CLI works too.

## 1. Create the connected app (one-time)

The OAuth app has to exist in a Salesforce org where you have admin rights. There are two ways to create it.

**A. Deploy the included config** (needs the `sf` CLI and admin access to the org):

```
cd salesforce
# edit force-app/main/default/connectedApps/Case_Discovery.connectedApp-meta.xml → contactEmail
sf project deploy start --target-org <your-admin-org> --source-dir force-app
```

Then open Setup → App Manager → **Case Discovery** → View → **Manage Consumer Details** and copy the **Consumer Key**.

**B. Create it in Setup by hand.** Go to Setup → App Manager → New Connected App, or New External Client App if your org only allows that type.

| Setting | Value |
|---|---|
| Enable OAuth | ✔ |
| Callback URL | `http://localhost:3000/oauth/callback` (or `APP_URL/oauth/callback`) |
| Scopes | *Manage user data via APIs (api)*, *Perform requests at any time (refresh_token, offline_access)* |
| Require PKCE | ✔ |
| Require Secret for Web Server Flow | ✘. If you keep this on, put the secret in `SF_CLIENT_SECRET`. |

Salesforce can take up to about 10 minutes to activate a new app.

## 2. Getting access to OrgCS

OrgCS only lets users sign in through connected apps that its admins have approved. An unapproved app gets **"OAUTH_APP_ACCESS_DENIED: user is not admin approved to access this app"**, which is the same error the Salesforce CLI got. That is an org security policy, and this app does not try to get around it.

To use it with OrgCS:
1. Ask the OrgCS admins or security team to install and approve the **Case Discovery** connected app. Give them its Consumer Key, the callback URL and the scopes (`api`, `refresh_token`), and say it is read-only.
2. After approval, users whose profile or permission set is assigned to the app can sign in.

Until then you can point `SF_LOGIN_URL` at any org where you control the app, such as your own dev org, to test the full flow.

## 3. Configure and run

```
copy .env.example .env      # start.cmd does this for you the first time
# set SF_CLIENT_ID (and SF_LOGIN_URL / GATEWAY_KEY if needed)
start.cmd                   # or: node server.js
```

Then:
1. Open http://localhost:3000.
2. Click **Log in with Salesforce** and sign in on the Salesforce page.
3. Enter a case number such as `488937954` or paste a case link, then click **Run discovery**. Placeholders turn into skeletons and then the filled brief below the form.

## Hosting for other users

1. Set `APP_URL` to the HTTPS address and `HOST=0.0.0.0`.
2. Run it behind an HTTPS reverse proxy.
3. Add `APP_URL/oauth/callback` to the connected app's callback URLs.

Sessions are held in memory, so a restart signs everyone out. That is fine for one instance. Multiple instances need a shared session store.

## Files

| Path | Purpose |
|---|---|
| `server.js` | HTTP server, OAuth login/callback/logout, session handling, `/api/discovery` |
| `lib/discovery.js` | Reads the case and account history (REST/SOQL), calls the LLM Gateway, builds time slots |
| `public/` | The page: login, case form, result canvas, export/print/copy |
| `salesforce/` | Connected app metadata (`Case_Discovery.connectedApp-meta.xml`) |
