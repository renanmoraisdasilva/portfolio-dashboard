# NTFY Alert Notifications

Portfolio alerts reach your phone through [ntfy.sh](https://ntfy.sh), the same
transport the OpenCode phone-alerts plugin uses. No account and no Home
Assistant automation are involved: the app posts to a topic and the ntfy app on
the phone subscribes to that topic.

```text
price refresh (worker) -> checkAndTriggerAlerts -> ntfyService -> ntfy.sh -> phone
```

## 1. The topic

The topic name is the only secret. Anyone who knows it can push notifications to
your phone and read the server's short-lived cache. Do not commit it, paste it
into a screenshot, or print it in logs.

You can reuse the OpenCode plugin's existing topic, which is the option this
repository assumes: one channel, two sources, and the notifications are
distinguishable by title and icon.

To read the OpenCode topic on this PC:

```powershell
Get-Content "$env:USERPROFILE\.config\opencode\phone-alerts\config.json"
```

Older installs stored it inside the installed plugin instead:

```powershell
Select-String -Path "$env:USERPROFILE\.config\opencode\plugins\phone-alerts.ts" -Pattern 'oc-[A-Za-z0-9_-]+'
```

To create a separate channel instead, subscribe the phone to a new random topic
such as `portfolio-<random>` and use that value below.

## 2. Configure the environment

### Production (Docker / Dokploy)

Both the web and worker containers need the variables. The worker is the process
that evaluates alerts after each price refresh, so a value set only on the web
service sends nothing when a price breaches a threshold.

```dotenv
PORTFOLIO_NTFY_TOPIC=<topic>
PORTFOLIO_NTFY_SERVER=https://ntfy.sh
```

`PORTFOLIO_NTFY_SERVER` is optional and defaults to `https://ntfy.sh`;
`docker-compose.yml` forwards both into both services. These are runtime
environment variables, never build arguments. A build `ARG`/`ENV` is persisted
into the published image, where `docker history` and `docker inspect` can read
it.

### Local development

`apps/api/.env` is gitignored. Copy the example and fill it in:

```bash
cp apps/api/.env.example apps/api/.env
```

If `PORTFOLIO_NTFY_TOPIC` is unset, alerts still work in the UI; only the phone
notification is skipped, and the server logs a warning instead of failing.

## 3. Notification format

Value alert:

```text
Title:    Portfolio alert: BTC
Priority: high
Tags:     chart_with_upwards_trend,moneybag
Body:     BTC is now $45,250.00 - above your $45,000.00 target.
```

Percentage alert:

```text
Title:    Portfolio alert: ETH
Priority: high
Tags:     chart_with_upwards_trend,moneybag
Body:     ETH moved 5.25% - above your 5% target.
```

The Settings modal's **Test Notify** button sends a different message so it is
never mistaken for a breach:

```text
Title:    Portfolio test notification
Priority: default
Tags:     test_tube
Body:     This is a test notification from portfolio-dashboard
```

OpenCode's phone alerts use session titles and the check/cross/lock/warning
tags, so a portfolio notification is visually distinct in the same channel.

## 4. Test it

From the dashboard: **Settings -> Test Notify**.

Or directly against the API:

```bash
curl -X POST http://localhost:3000/api/alerts/test-notify \
  -H "Content-Type: application/json" \
  -d '{"message":"hello from the portfolio API"}'
```

A `503` means `PORTFOLIO_NTFY_TOPIC` is not set on the process that served the
request. A `502` means ntfy rejected the push or could not be reached; the
response detail and the server log name the status.

To verify ntfy accepted a message even if the phone stayed quiet, read the
server cache:

```bash
curl -s "https://ntfy.sh/<topic>/json?poll=1&since=10m"
```

If the message is cached but no popup appeared, the problem is on the phone:
subscription, notification permission, battery optimization, or Do Not Disturb.

## 5. Alert triggering

Alerts are evaluated every 8 minutes, right after prices refresh. When a
condition is met:

1. The alert row is marked triggered in `portfolio.db`.
2. `sendAlertNotification` posts to the ntfy topic.
3. The phone shows the notification.

Each alert triggers once until it is dismissed in the UI, and it re-arms when the
condition clears.

## Troubleshooting

- **503 from Test Notify**: `PORTFOLIO_NTFY_TOPIC` is missing from the process
  environment. In production, check the worker's environment too.
- **502 with `ntfy 4xx`**: the topic is invalid or the server rejected the push.
- **502 with a network error**: the container cannot reach `ntfy.sh`; check DNS
  and egress.
- **Nothing after a real breach**: confirm the worker has the variables. The web
  service does not run the price refresh loop.
- **Server logs**: look for `ntfy notification sent` / `ntfy notification failed`.
