# example: arduino-control

A server for boards running the [SuperLine Arduino library](../../arduino/SuperLine), with a web page that shows
what each feature of the library does. One Worker, one Durable Object per account, one D1 database.

- **Better Auth** handles accounts (email and password) and board keys (its API-key plugin), stored in D1.
- **The Worker** checks every connection: a board by its key or a sign-in token, the page by its session cookie.
  It forwards the socket to the account's Durable Object and names the caller in headers.
- **The Durable Object** runs the super-line server: the account's boards, its page and its `readings` rows.
  A board that dials with `?encoding=msgpack` speaks MessagePack; the page speaks JSON.

The page has one tab per feature:

| Tab | What it shows | Library call |
| --- | --- | --- |
| Boards | boards online, their encoding and last report; create and delete keys | `line.apiKey(...)`, `line.msgpack()` |
| Requests | every request a board makes, live | `line.request(...)` |
| Events & topics | publish a headline, send a burst of ticks, switch a board's LED and its e-paper layout | `line.subscribe(...)`, `line.on(...)` |
| Rows | the `readings` collection, edited here and by boards | `line.collection(...).subscribe(...)` |
| Sketch | the `Control` example with this server's address filled in | |

The board half is the library's `Control` example (`arduino/SuperLine/examples/Control`). `ControlEPaper` is the
same board with a 7.5" e-paper panel: the headline, the tick count, the LED, the rows and the board's last report
each have their own part of the screen, and the page picks one of three layouts. Flash it with
`PLATFORMIO_SRC_DIR=SuperLine/examples/ControlEPaper` and `-e epaper`.

## Run it locally

From the repo root, once: `pnpm install`. Then, from this directory:

```bash
echo "BETTER_AUTH_SECRET=$(openssl rand -hex 32)" > .dev.vars
pnpm dev
```

`pnpm dev` applies the D1 migration locally and starts `wrangler dev` on every network interface, so a board on
the same network reaches it. Open the URL it prints, create an account, then create a key on the Boards tab.

Flash a board against it from `arduino/` (Wi-Fi name and password come from `arduino/.env`):

```bash
SUPERLINE_HOST=<this machine's address> SUPERLINE_PORT=8787 SUPERLINE_API_KEY=ard_... \
  PLATFORMIO_SRC_DIR=SuperLine/examples/Control PLATFORMIO_BUILD_FLAGS="-D SUPERLINE_PLAIN" \
  pio run -e esp32 -t upload
```

## Deploy

```bash
pnpm setup:remote
```

Once: it writes `.dev.vars` if there is none, creates the D1 database, saves its id to `wrangler.jsonc`, applies
the migration and deploys. The route in `wrangler.jsonc` is a custom domain; change it to one of your own zones.
Later deploys need only `pnpm exec wrangler deploy --secrets-file .dev.vars`.

A deployed board connects over `wss://` on port 443, so it is flashed without `SUPERLINE_PLAIN`.

Anyone who reaches the page can create an account: there is no email verification.
