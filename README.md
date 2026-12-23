# Uptime Watch

Find out your website is down before your customers do.

The restaurant's booking page, the dentist's site, the little shop online. When one of them goes down on a
Saturday, often nobody notices until Monday. Uptime Watch checks a site every 5 minutes, emails the owner when
it stops answering and again when it's back, and gives every site a public status page they can share.

**Try the demo:** https://fahadasad10.github.io/uptime-watch/ (three made-up sites with sample history)

![A status page during an outage](docs/status-down.png)

## What it does

- Paste an address and, optionally, an email. It's checked once straight away, so a typo shows up now and not
  as a fake outage tonight.
- Every 5 minutes every site gets a real `GET`. Anything from 200 to 399 counts as up, redirects are followed.
- **Two failures in a row** (10 minutes) is an outage, because a single failed check is usually a blip.
  You get one email when it goes down and one when it's back, with how long it was down.
- A status page per site: up or down right now, uptime for 24 hours and 30 days, a bar per day,
  response times for the last 24 hours, and a list of outages.
- Only the person who added a site can delete it (a private key kept in their browser).

## How it runs on AWS

```
EventBridge Scheduler, every 5 minutes ──> Lambda: checker (16 checks in parallel)
                                              ├─> the websites
                                              ├─> DynamoDB: check, day counters, incidents
                                              └─> SES: "Forno Rossi is down" / "back up"

browser ──> API Gateway (HTTP API) ──> Lambda (page + JSON API) ──> DynamoDB
CloudWatch alarm if the checker itself fails ──> SNS ──> my inbox
```

Things I had to get right:

- **It can't be used to attack AWS itself.** A checker that fetches any URL people type is an SSRF risk: someone
  could add `http://169.254.169.254/` and read the cloud metadata. Every check resolves the host first and
  refuses private, loopback, link-local and other non-public addresses, then connects to the exact IP it
  approved (so DNS can't switch it in between) while still sending the real host name for TLS. Redirects are
  re-checked the same way. Only ports 80 and 443. Tests cover each of these.
- **Status pages don't read thousands of rows.** Each check also bumps a per-day counter row, so 30 days of
  uptime is 30 small reads instead of 8,640. Raw checks expire after 31 days through DynamoDB TTL.
- **Who watches the watcher.** A CloudWatch alarm emails me if the checker Lambda itself fails twice in an hour.
- **Cost stays at zero.** About 8,600 scheduled runs a month, a cap of 100 sites per deployment, at most
  5 new sites per IP per day, and the HTTP API throttled at 10 requests a second.

## Deploy it

Open **CloudShell** in the AWS console and run:

```bash
git clone https://github.com/FahadAsad10/uptime-watch && cd uptime-watch
bash scripts/deploy.sh you@example.com
```

`you@example.com` is the address alerts come from. SES emails it a link; click it once. While the account is in
the SES sandbox, each owner also gets a verification link when they add their email.
To remove everything: `sam delete --stack-name uptime-watch`.

## Run it locally

```bash
pip install -r requirements-dev.txt
python scripts/local.py     # http://localhost:8000, DynamoDB and SES faked with moto
pytest -q                   # 23 tests: SSRF guard, real HTTP checks against a local server, outage emails
```

## Files

```
src/uptime_watch/probe.py     one HTTP check, URL rules, the SSRF guard
src/uptime_watch/stats.py     uptime, daily bars, when a blip becomes an outage (no AWS)
src/uptime_watch/checker.py   the 5-minute job
src/uptime_watch/store.py     DynamoDB
src/uptime_watch/handler.py   HTTP routes
src/uptime_watch/static/      the page and the charts (plain SVG, no chart library)
template.yaml                 everything on AWS, one SAM template
```

## License

MIT
