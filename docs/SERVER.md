# Server

How the product runs on one Linux server. Tested with Docker on a Mac. **Not yet run on a real
server.** Results: the last section.

## What runs

| Part | What it does | Limit |
|---|---|---|
| `web` | The website, on a port only this server can reach | 768 MB, 1 CPU |
| `worker` | Reads invoices | 2 GB, 1.5 CPU |
| `db` | PostgreSQL 18, on a network with no way in from outside | 768 MB, 1 CPU |
| `monitor` | Checks everything every 5 minutes and emails you | 384 MB, 0.5 CPU |
| `backup` | One encrypted backup a day, stored on another machine | 512 MB, 1 CPU |
| `proxy` | HTTPS. Only if nothing else on the server does that already | 128 MB, 0.5 CPU |
| the builder | Builds a new version. Runs during a deploy only | 3 GB, 2 CPU |

Staging and production are two separate copies: own database, files, network, passwords and limits.
Together they can use at most about 9 GB of memory. In practice it is far less; see the last section.

Customer files are on a Docker volume. No web server publishes that folder: a file is only sent to a
signed-in person of the company it belongs to.

The website, worker and monitor run without administrator rights, cannot change their own code, and
get only the passwords they need. The database's admin password is used by deploys and backups only.

## Before the first deploy

Nothing here has been done yet. Each step needs the owner's approval.

1. **Look first, change nothing:** free memory and disk, what else runs, which ports are taken. Needed:
   Docker 28 or newer with Compose and Buildx, about 2 GB of free memory for one environment and 3 GB more
   during a deploy, and 20 GB of free disk. One version takes about 1.7 GB, each environment keeps two, and
   the build cache is kept under 5 GB.
2. **Folder and user.** One folder, `/srv/invoice-inbox`, owned by a user that may use Docker.
3. **Settings**, once for each environment. You fill them in; they never leave the server:

   ```bash
   mkdir -p /srv/invoice-inbox/staging && umask 077
   sh deploy/new-settings.sh > /srv/invoice-inbox/staging/settings    # makes new passwords
   nano /srv/invoice-inbox/staging/settings                           # replace every <placeholder>
   ```

4. **HTTPS.** If the server already has nginx, Caddy or Traefik for your other projects, add a site
   that forwards to `127.0.0.1:<WEB_PORT>`. It must pass on the visitor's address by adding to
   `X-Forwarded-For`, and allow uploads of 25 MB. If ports 80 and 443 are free, use our own proxy:
   `COMPOSE_PROFILES=https`.
5. **Firewall.** Only 22, 80 and 443 open from outside. Docker opens the ports it publishes past `ufw`,
   so this setup publishes nothing except to `127.0.0.1`, and 80 and 443 when the proxy is used.
6. **Backups.** Make the key pair on your own computer with `age-keygen -o invoice-inbox.key`. Keep that
   file somewhere safe, such as a password manager, **not** on the server. Without it no backup can
   ever be opened. Only the public key goes into the settings. At the storage provider, turn on
   versioning, so that someone who breaks into the server cannot destroy the backups, **and** a rule that
   removes old versions after 7 days. Without that rule, deleted customer data is kept there forever.
7. **Email domain:** SPF, DKIM and DMARC records, as your email service tells you. Then check:
   `inbox.sh staging test-email`.
8. **A check from outside.** The monitor cannot tell you that the whole server is gone. Create a
   heartbeat check at a monitoring service and put its address in `HEARTBEAT_URL`.

## Everyday commands

From your computer, with only committed code:

```bash
deploy/ship.sh user@server staging               # deploy
deploy/ship.sh user@server staging rollback      # back to the version before
deploy/ship.sh user@server staging status        # what runs, and what is wrong
deploy/ship.sh user@server staging company "Name" owner@example.com
deploy/ship.sh user@server staging admin add you@example.com   # may open the admin pages; or: admin remove
deploy/ship.sh user@server staging backup        # now, besides the daily one
deploy/ship.sh user@server staging backups       # list them
deploy/ship.sh user@server staging attack        # the attack tests, against the running site
```

- **A deploy** makes a backup, updates the database, starts the new version and waits until it is
  healthy. If it is not, the old version is started again by itself.
- **A rollback** changes the code only. That is safe because database changes only ever add things.
- **The attack tests** make two companies on staging, attack one as the other through every route, and
  remove both. They pause the worker for a few seconds and refuse to run on production. The site sends
  a few invitations to addresses that do not exist; your email service shows those as bounced.
- **Production** is deployed from `main` only, and asks you to type `production`.

## Change a password, key or limit

Change it in the `settings` file on the server, then deploy the same version again. That restarts the
parts that use it, and sets new `DEP_*` passwords in the database.

`DB_ADMIN_PASSWORD` is the exception: change it in the database first, then in the settings.

```bash
docker exec -it invoice-inbox-staging-db-1 psql -U inbox_admin invoice_inbox -c '\password'
```

## Restore a backup

Practise this on staging every month. Copy the private key to the server for as long as it takes:

```bash
/srv/invoice-inbox/releases/<version>/deploy/inbox.sh staging restore <name> invoice-inbox.key
rm invoice-inbox.key
```

This replaces all data of that environment, and signs people in as they were at that moment. Never
restore production data on staging unless you delete it again afterwards: staging is less guarded.

**Move to a new server:** install Docker, make the folder and settings, deploy, then restore.

## How long backups keep deleted data

A backup is a copy of everything at that moment, so an invoice deleted today is still in the backups
made before. They are removed after `BACKUP_KEEP_DAYS` (30 days). With versioning at the storage
provider, add the days it keeps old versions: 30 + 7 = 37. After that, no copy is left. Put the real number
in the privacy policy.

## Tested on 2026-12-23

With Docker on a Mac (arm64), a stand-in for the AI model, a fake mailbox, and a second container as the
"other machine" for backups.

| What | Result |
|---|---|
| First deploy on an empty server | All parts healthy, 9 database changes applied |
| A customer: invitation email, password, upload, reading, page image | Works. No invoice text in the logs |
| An image without text, read with text recognition | 2.6 s, worker at most 373 MB |
| Memory of everything together, idle | Under 400 MB |
| The attack tests against the running site, also right after the first deploy | 60 of 60 |
| Deploy where the website does not start | Old version back by itself, exit code 1 |
| Deploy where only the worker crashes | Old version back by itself, exit code 1 |
| Good deploy, then `rollback` | Rollback took 17 s, data kept |
| Site not answering during those four | 8 of 385 checks, one per second |
| Backup, then deleted and added invoices, then restore | All 26 compared tables and all files identical |
| Restore with the wrong key, or answering "no" | Nothing changed |
| Daily backup | Started by itself at the set time |
| Backups 52 and 28 days old | The first removed, the second kept |
| HTTPS proxy with a faked `X-Forwarded-For` | Login limit still works |
| The database container reaching the internet | Not possible |
| Deploying a new version after the first | 86 to 187 s on a slow connection. The builder used at most 1.7 GB of memory |
| Build cache after five deploys | Under 5 GB. The cache of other projects did not change |

**Not tested:** a real server, a real domain and certificate, a real email service, a real storage
provider, an Intel/AMD processor, and running for longer than an hour.
