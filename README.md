# Billon by MADY Labs

Billon has a browser-local sample workspace and a self-hosted outlet workspace. Both use the same order and inventory rules. They keep separate records.

## Start an outlet

Use Node.js 24 or later. Create a permissions-restricted environment file outside the site directory, replace the password placeholders with unique passwords of at least 12 characters, and set these values.

```dotenv
BILLON_USERS='[{"username":"owner","password":"replace-owner-password","role":"manager"},{"username":"counter","password":"replace-counter-password","role":"cashier"},{"username":"kitchen","password":"replace-kitchen-password","role":"kitchen"}]'
BILLON_DB=/absolute/path/to/outlet.sqlite
```

Run from this directory.

```sh
node --env-file=/absolute/path/to/billon.env server.mjs
```

Open http://127.0.0.1:8787/workspace.html. Sign in with the manager account. New outlets start with the sample menu and stock. Use separate database files and deployments per outlet.

For multiple devices, run Billon on a restaurant-managed machine on the local network. Put an HTTPS reverse proxy in front of the process, forward the original Host header, and set `BILLON_ORIGIN` to the full HTTPS origin. Ensure each device trusts the proxy's certificate. Keep the Node port private. Once the LAN, local DNS, and certificate are in place, billing and kitchen operations can reach the same server over the LAN during an internet outage. The server machine and LAN remain required.

## Verify an outlet

Run the disposable HTTP and restart checks with `node tests/outlet.mjs`. The test binds to loopback on port 18787, which can be overridden through `BILLON_TEST_PORT`.

Sign in as a cashier and open a table or a takeaway order. Add items, send the order, and record a payment. Sign in separately as kitchen staff and move the ticket to Ready. Sign in as a manager to view stock, sales, payout comparisons, and audit activity. From Service, create a one-time guest link for a free table. Guests on the reachable network can scan the QR code or open the link and choose items, and their order opens as a draft for staff to review.

Card and UPI selections record externally collected tender. Refund entries record an external refund. Verify and execute the movement of funds in the payment provider's system. Configure applicable tax settings and confirm invoice requirements before using receipt output for trading.

## Backups

Managers can download an outlet snapshot from **Outlet activity**. To create a consistent database backup while the server is running, use SQLite's online backup API through the included command.

```sh
node outlet-backup.mjs /absolute/path/to/outlet.sqlite /absolute/path/to/new-backup.sqlite
```

Restore into a separate file using the same command with the backup as the source. Point a test instance at the new file with `BILLON_DB`. The command refuses to overwrite an existing file. Keep backups protected because they contain outlet and customer records.

## Run the browser-local demo

```sh
python3 -m http.server 8765 --bind 127.0.0.1 --directory dist
```

Open http://127.0.0.1:8765. The hosted static Site uses this demo mode. It never loads self-hosted outlet records.
