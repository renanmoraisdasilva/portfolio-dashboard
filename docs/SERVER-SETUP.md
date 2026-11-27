# Portfolio Dashboard — Server Setup (Ubuntu + Docker)

## Prerequisites

- Fresh Ubuntu server (root access, simple root password)
- Internet connection verified
- GitHub Personal Access Token (PAT) with `read:packages` scope — needed because the Docker image is in a **private** GitHub Container Registry
- An exact Portfolio commit SHA to deploy

---

## 1. First-time login to GHCR

```bash
export PAT="<your-github-pat>"
echo "$PAT" | docker login ghcr.io -u renanmoraisdasilva --password-stdin
export PORTFOLIO_IMAGE_TAG="<commit-sha>"
```

Pull the image manually to verify access:

```bash
docker pull "ghcr.io/renanmoraisdasilva/portfolio-dashboard:${PORTFOLIO_IMAGE_TAG}"
```

Check container logs at any time:

```bash
docker logs portfolio-dashboard
```

---

## 2. Persistent data directory

The database lives on the host so it survives container restarts and image updates.  
**If this volume is missing, all data is lost on restart.**

```bash
mkdir -p /opt/portfolio/data
chown -R root:root /opt/portfolio/data
```

---

## 3. Dokploy deployment

Create Portfolio as a Dokploy Docker Compose application using the repository's
`docker-compose.yml`. Configure the GHCR registry in Dokploy and provide this
required application environment variable:

```dotenv
PORTFOLIO_IMAGE_TAG=<full-commit-sha>
```

Keep the Compose health check enabled. The web service is published on host port
`3002` and serves container port `3000`; Dokploy retains host ports `80`, `443`,
and `3000`. Preserve the `/opt/portfolio/data` bind mount so the SQLite data
survives redeployments. Do not add `container_name` values or change the image
tag to `latest`.

Portfolio telemetry is sent to the shared SigNoz installation managed by
`server-infra`. The production Compose file points web and worker processes at
the host OTLP HTTP endpoint on port `4318`. SigNoz is the only observability
stack: Portfolio runs no separate metrics, tracing, or dashboards service.

To ship a new release, set `PORTFOLIO_IMAGE_TAG` to the new commit SHA in the
Dokploy application environment and redeploy. Dokploy keeps the previous
release for rollback, and the `/opt/portfolio/data` bind mount is preserved
across redeployments.

---

## 4. Environment variables / secrets

### PORTFOLIO_NTFY_TOPIC

Portfolio alerts are pushed through [ntfy.sh](https://ntfy.sh) — the same
transport the OpenCode phone-alerts plugin uses — so one topic can ring the same
phone from both apps. Set these **runtime environment variables** in the Dokploy
application environment; `docker-compose.yml` forwards them to both services:

```dotenv
PORTFOLIO_NTFY_TOPIC=<topic>
PORTFOLIO_NTFY_SERVER=https://ntfy.sh
```

`PORTFOLIO_NTFY_SERVER` is optional and defaults to `https://ntfy.sh`. The topic
is the only secret: anyone holding it can push to the phone, which is why it
lives in the deployment environment and nowhere in the artifact. The **worker**
needs it too — the alert check runs there after each price refresh, so a topic
set only on the web service notifies nobody.

They are deployment configuration, not part of the image, so they are never
passed as a `--build-arg` or written into the `Dockerfile`. An `ENV` is
persisted into the image config, and the image is published on every commit.

**To rotate or change the topic**, change the value in Dokploy and redeploy. No
rebuild, no new image tag, no GitHub Actions secret: `PORTFOLIO_IMAGE_TAG` keeps
pointing at the same commit.

**Local development** uses `apps/api/.env` (ignored by git). Copy
`apps/api/.env.example` and fill in the topic.

Full details, including the notification format and troubleshooting, are in
[NTFY_SETUP.md](NTFY_SETUP.md).

---

## 5. Accessing the database directly on the server

```bash
cd /opt/portfolio/data
sqlite3 portfolio.db
```
