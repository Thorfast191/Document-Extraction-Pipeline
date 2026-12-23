# When something goes wrong

Commands run on the server. `inbox` stands for
`/srv/invoice-inbox/releases/<version>/deploy/inbox.sh`; the version is in `production/current`.
Write down what you see and do, with times. You will need it.

## 1. A data leak, or you suspect one

Someone saw data of another company, a password or key got out, or a stranger was on the server.

1. **Stop access:** `docker stop invoice-inbox-production-web-1`. The site is down; the data is safe.
   Do not delete anything: it is evidence.
2. **Keep the evidence:** `inbox production logs > ~/incident-logs.txt`, and `inbox production backup`.
3. **Lock out whoever it is.** Replace in `production/settings`, then run `inbox production deploy`:
   - `AUTH_SECRET` signs everyone out.
   - The `DEP_*` passwords are set in the database by the deploy.
   - `ANTHROPIC_API_KEY`: revoke the old one at the provider first.
   - `OFFSITE_*`: revoke the old key at the storage provider first.
4. **Find out what was seen.** `history` in the account download, and the table `audit_events`, say who
   exported, corrected and deleted what, and when. They do not record who only looked.
5. **Tell the companies affected**, quickly and plainly: what happened, which data, since when, what you
   did, what they should do. The law often sets a deadline; under the EU's GDPR it is 72 hours to
   tell the authority. **Ask a lawyer the same day** which rules apply to you and your customers.
6. Fix the cause, add a test that would have caught it, and only then open the site again.

## 2. The site is down

1. `inbox production status` says what does not work.
2. **It started after a deploy:** `inbox production rollback`.
3. **"The disk is almost full":** see what takes the space with `docker system df` and `df -h`. Other
   projects may be the cause. Do not run `docker system prune`: it affects them too.
4. **The database does not start:** `inbox production logs db`. Never delete its volume. If the data is
   damaged, restore the last backup: `docs/SERVER.md`.
5. **The whole server is gone:** a new server and the last backup: `docs/SERVER.md`, "Move to a new server".
   You lose what happened after that backup, at most a day.
6. Tell customers when it takes longer than an hour.

## 3. A runaway AI bill

Fastest: on the admin page, set the limit of the company that causes it to 0. Its invoices then wait.

The limits stop this by themselves: `AI_LIMIT_PER_BUSINESS_USD` for each company and
`AI_LIMIT_TOTAL_USD` for all together. The monitor warns at 80%.

1. **Stop all reading now:** `docker stop invoice-inbox-production-worker-1`. Uploads still work and wait.
2. Compare our count with the provider's: `docs/RUNBOOK.md`, "Cost per document". If theirs is much
   higher, someone else has the key: revoke it.
3. Set a hard limit at the provider as well, below what you can afford to lose.
4. Start again with `docker start invoice-inbox-production-worker-1`.

## 4. Invoices are not being read

1. `inbox production logs worker`. The lines hold ids and error types, never invoice contents.
2. **Errors that name the AI provider:** look at its status page. Invoices are tried 3 times, then marked
   as failed with a "Try again" button.
3. **No lines at all:** `docker restart invoice-inbox-production-worker-1`. An invoice it was working on is
   picked up again after 3 minutes.

## 5. Wrong values were exported

1. Turn off automatic approval if it is on: empty `AUTO_APPROVE`, deploy.
2. Find who exported the invoice and when, in the history. Tell them which values were wrong.
3. Add the invoice to `private-samples/` if the customer agrees, so it is measured from now on.
