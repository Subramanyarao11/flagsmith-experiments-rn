# Self-hosted Flagsmith

Runs Flagsmith with Experimentation enabled, storing SDK events in its own Postgres database. Intended for local development, the example app and demos.

## Start

```sh
cd selfhost
cp .env.example .env
# Fill in the three secrets, for example with: openssl rand -hex 32
docker compose up -d
```

The dashboard and API are on <http://localhost:8000>. On first start, open <http://localhost:8000/api/v1/users/config/init/> to create the admin user, or sign up in the dashboard.

## Store experiment events

Each environment needs a warehouse connection before Flagsmith accepts SDK events. For self-hosted Flagsmith, point it at Flagsmith's own database:

```sh
curl -X POST "http://localhost:8000/api/v1/environments/$ENVIRONMENT_KEY/warehouse-connections/" \
  -H "Authorization: Token $FLAGSMITH_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"warehouse_type":"postgres","name":"Flagsmith database","config":{"source":"flagsmith_database"}}'
```

Take both values from your shell environment, not from a committed file. The `flagsmith` warehouse type is for Flagsmith Cloud; using it here makes the events endpoint answer 404 "This environment does not store events in Flagsmith".

## Point an SDK at it

```ts
flagsmith.init({
  environmentID: '<client-side environment key>',
  api: 'http://localhost:8000/api/v1/',
  enableEvents: true,
  eventProcessorConfig: { eventsApiUrl: 'http://localhost:8000/api/' },
});
```

An iOS simulator reaches the host on `localhost`, an Android emulator on `10.0.2.2`, and a physical device needs your machine's LAN address or a public URL.

## Exposing it beyond your machine

The defaults bind to `127.0.0.1`. Before setting `FLAGSMITH_BIND_ADDRESS=0.0.0.0` or deploying to a server, put it behind TLS, set `FLAGSMITH_DOMAIN` and `DJANGO_ALLOWED_HOSTS` to your hostname, and set `PREVENT_SIGNUP=true` once your admin account exists.

## Deploy on Render

[`render.yaml`](render.yaml) is a Render Blueprint that runs the same Flagsmith version with HTTPS, so phones and testers can reach it.

| Resource | Plan | Cost |
| --- | --- | --- |
| Web service `flagsmith` | `0.5c-512mb` (0.5 CPU, 512 MB) | $7/month, prorated per second |
| Postgres `flagsmith-db` | `free` | Free; expires after 30 days. Switch to `0.1c-256mb` ($6/month) to keep it |

Both run in Singapore; change `region` in both places if your users are elsewhere. The free web plan works too, but it sleeps after 15 minutes idle and takes about a minute to wake, which makes SDK requests time out.

1. In the Render dashboard: **New > Blueprint**, pick this repository, and set the Blueprint path to `selfhost/render.yaml`.
2. When prompted, set `DJANGO_ALLOWED_HOSTS` and `FLAGSMITH_DOMAIN` to the service hostname Render will give you, such as `flagsmith-abcd.onrender.com`. If you do not know it yet, enter a placeholder, deploy, then correct both in the service's **Environment** tab and redeploy.
3. Render generates `DJANGO_SECRET_KEY` and `WAREHOUSE_CREDENTIALS_SECRET`. The database accepts connections only from Render's private network.
4. As soon as the deploy is live, open `https://<hostname>/api/v1/users/config/init/` and create the admin user. Until you do, anyone who finds the URL could.
5. Set `PREVENT_SIGNUP` to `true` in the **Environment** tab and redeploy.
6. Create the warehouse connection for each environment, as in [Store experiment events](#store-experiment-events), using `https://<hostname>`.

Point SDKs at `https://<hostname>/api/v1/`, with events at `https://<hostname>/api/`. Images from a registry are not redeployed automatically: after changing the image tag, deploy manually.

## Stop

```sh
docker compose down      # keep data
docker compose down -v   # also delete the database volume
```
