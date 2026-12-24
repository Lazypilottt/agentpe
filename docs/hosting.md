# Hosting a public sandbox

> Independent simulator, not affiliated with NPCI or any bank.

**You probably do not need this.** The button in the [README](../README.md#quick-start) gives everyone a private copy in GitHub Codespaces, which costs you nothing. Visitors use their own free GitHub allowance, 120 core-hours a month on a personal account, or about 60 hours on the smallest machine. Without a payment method on file, GitHub stops at the limit and charges nothing.

The rest of this page is for one shared sandbox that is always on. **It costs money every month.**

This puts the switch, dashboard, store, payment tools and AP2 service on [Fly.io](https://fly.io), with the database on [Neon](https://neon.tech). Anyone can then use it without signing up. It has been rehearsed with containers on one computer, not yet on Fly.io itself.

## What it costs

Both prices are from the providers' documentation in December 2026. Check them before you start.

- **Fly.io:** about $12 a month. Three small machines in Singapore always run. The dashboard and payment tools sleep when nobody uses them.
- **Neon:** about $19 a month on the Launch plan. The switch looks for due work several times a second, so the database never sleeps. That is about 183 compute hours a month at the smallest size, and the free plan has 100.

## Set it up once

1. **Neon:** create a project in Singapore (`aws-ap-southeast-1`). Copy the **direct** connection details, not the pooled ones.
2. **Fly.io:** create an organization and add a payment method. Then make a token for that organization only:

   ```bash
   fly tokens create org --org YOUR_ORG --name agentpe-deploy --expiry 8760h
   ```

3. **GitHub:** in the repository's settings, under **Secrets and variables**, then **Actions**, add these.

   | Secret              | Value                                                    |
   | ------------------- | -------------------------------------------------------- |
   | `FLY_API_TOKEN`     | The token, including the word `FlyV1` at the start       |
   | `DATABASE_URL`      | `jdbc:postgresql://NEON_HOST/NAME?sslmode=require`       |
   | `DATABASE_USER`     | From Neon                                                |
   | `DATABASE_PASSWORD` | From Neon                                                |
   | `SIM_ADMIN_TOKEN`   | A long random value, such as from `openssl rand -hex 32` |
   | `WEBHOOK_SECRET`    | Another long random value                                |

   | Variable     | Value                                                                              |
   | ------------ | ---------------------------------------------------------------------------------- |
   | `FLY_ORG`    | The organization's short name                                                      |
   | `APP_PREFIX` | Starts every app's name, such as `agentpe`. Names on Fly.io are shared by everyone |

## Deploy

On GitHub, open **Actions**, choose **Deploy** and press **Run workflow**. It builds the five images, starts them and checks that each one answers. Run it again to update.

| What          | Address                                |
| ------------- | -------------------------------------- |
| Dashboard     | `https://APP_PREFIX-dashboard.fly.dev` |
| Bank app      | the dashboard's address with `/bank`   |
| Switch API    | the dashboard's address with `/api`    |
| Store         | `https://APP_PREFIX-store.fly.dev`     |
| Payment tools | `https://APP_PREFIX-mcp.fly.dev/mcp`   |
| AP2           | `https://APP_PREFIX-ap2.fly.dev`       |

## What visitors can and cannot do

- **Everyone shares the same accounts.** The test PINs, the agent token and the shops' keys are in this repository on purpose.
- **Everything typed in is public** until the next reset, so nobody should enter real names or numbers.
- **Only you have the admin token.** The clock, bank failures, chaos mode, the experimental registry and the reset need it.
- **Someone can spend Aditya's money or lock the PIN.** The nightly reset repairs that.

## Nightly reset

The **Nightly reset** workflow puts every account, payment and basket back to the start at about 00:07 in India. You can also run it by hand. GitHub stops scheduled workflows in a public repository after 60 days without activity. It sends you an email, and one click turns it on again.

## Limits

Each visitor is counted by the address that Fly.io reports in `Fly-Client-IP`:

| Part                  | Each visitor may                                      |
| --------------------- | ----------------------------------------------------- |
| Switch API            | send 1,200 requests a minute and hold 30 open at once |
| Dashboard's own pages | load 10 files a second, with up to 100 at once        |
| Store                 | send 300 requests a minute                            |
| Payment tools and AP2 | send 120 requests a minute each                       |

Too many requests get a 429 answer. Bodies are limited to 64 KB, or 100 KB for the payment tools. Requests between AgentPe's own parts do not have that header and are not counted. To change a limit, edit [`deploy/fly/`](../deploy/fly) and deploy.

On another host, set `CLIENT_IP_HEADER` to a header that its proxy always sets itself. If visitors can send the header, they can get around the limits. The dashboard's limits are in `dashboard/nginx.conf.template` and always use `Fly-Client-IP`.
