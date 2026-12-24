# example: react-chat-cloudflare

A multi-tenant, Slack-shaped chat on Cloudflare. Accounts and organizations are in one **D1** database. Each
organization's channels, messages, reactions, documents and boards are in its own **Durable Object**. Attached files are in one
private **R2** bucket.

```
browser ── /api/auth/* ──▶ Worker ──▶ D1: users, sessions, organizations, members, invitations
        ── /ws?org=<id> ─▶ Worker: is there a session, and is this person in this org? (D1)
                             └──▶ the org's Durable Object: channels, messages, documents, boards, who is online
        ── /api/files ───▶ Worker: the same check, then the object says whether you are in the channel
                             └──▶ R2: the bytes
```

- **[Better Auth](https://better-auth.com)** with its organization plugin owns accounts, organizations and invitations.
- **`@super-line/plugin-chat`** owns channels, membership, message history and the document beside each channel.
- **React** draws it. The interface comes from [`react-chat-transports`](../react-chat-transports).

## Run it locally

From the repo root, once:

```bash
pnpm install
```

Then, from this directory:

```bash
cp .dev.vars.example .dev.vars   # holds BETTER_AUTH_SECRET for wrangler dev
pnpm dev                         # vite build, apply the D1 migration locally, wrangler dev
```

1. Open `http://localhost:8787`, sign up, and create an organization. You land in its `#general`.
2. Open **People & invites** at the bottom left, enter a second email address, and copy the link. No email is sent.
3. Open the link in a private window and sign up with that address. Only that address can accept.

Tabs of one browser share the session cookie, so a second person needs a private window or another browser.

## What to try

- **Separate organizations.** Create a second one from the switcher at the top left. It has its own channels, people
  and history. Each organization has its own address, `/o/<slug>`, so two can be open in two tabs.
- **Removing someone.** With the second person connected, remove them in **People & invites**. Their page closes at
  once.
- **A wake.** Close any open document or board, stay idle for 15 seconds, then send a message. The terminal prints
  `org node constructed` again: the object had left memory and came back, and neither window reconnected.
- **The channel document.** Press **Doc** in two windows and type in both.
- **Boards.** Press **+** next to **Boards** in the sidebar, open the board in two windows and draw in both.
- **Mentioning a board.** Type `@` in a message and pick a board, or create one with the title you typed. Point at the
  mention for a live preview. The board lists the messages that mention it.
- **Reactions.** Point at a message and press the smiley. Press an emoji under a message to add yours or take it back.
- **Files.** Use the paperclip, paste, or drop files on the message box: up to 10 per message, 25 MB each.

## Deploy it

```bash
pnpm exec wrangler login
pnpm exec wrangler d1 create react-chat-cloudflare   # paste the id it prints into wrangler.jsonc
pnpm exec wrangler r2 bucket create react-chat-cloudflare-files
pnpm run deploy                                      # vite build, D1 migration, wrangler deploy
pnpm exec wrangler secret put BETTER_AUTH_SECRET     # for example, from `openssl rand -base64 32`
pnpm tail                                            # live logs
```

Anyone who can reach the URL can sign up and create an organization.

## How it fits together

- **`src/worker.ts`** has both halves of the server.
  - The Worker runs Better Auth on `/api/auth/*`. On `/ws` it checks the session and the organization membership in
    D1, writes the person's id and name into two request headers, and forwards the upgrade to the object named after
    the organization's id. Anyone else is closed with code 4401, which the client does not retry, and no object wakes.
  - `OrgNode` is one organization's super-line node. It trusts those two headers because only the Worker can reach it.
    It never queries D1, and no code in it names another organization.
- **`src/contract.ts`** is what a node serves. plugin-chat normally sits beside plugin-auth, which provides the `users`
  and `userPresence` collections. Better Auth replaces plugin-auth here, so the contract declares both itself.
- **Reactions and files are this example's own**, added beside plugin-chat. The contract declares two more collections:
  `reactions`, which clients read live and change through a `react` request, and `files`, which only the server sees.
  plugin-chat's hooks connect them to messages, so deleting a message or a channel deletes its reactions and files.
- **A board belongs to the organization, not to a channel.** It is a row in `boards`, for its title, and a drawing in
  `boardDrawings` under the same id. A message mentions it as `[board:<id>]` in its text, so renaming a board renames it
  in every message. "Mentioned in" is a query over the messages, not a stored list.
- **`src/components/board-view.tsx`** is [Excalidraw](https://github.com/excalidraw/excalidraw) bound to a Yjs
  document by [y-excalidraw](https://github.com/RahulBadenkal/y-excalidraw). The document is a super-line CRDT collection,
  so there is no Yjs provider. y-excalidraw 2.0.12 deletes the wrong shapes after a restack and throws when two people
  add a shape at once. `patches/` at the repo root fixes both, so copy that patch along with the code.
- **`src/components/workspace.tsx`** opens one connection, to the organization in the address bar.
- **`migrations/`** holds Better Auth's schema as plain SQL.

## Things to know

- **A socket is checked when it opens, not after.** So removing someone has two steps. Better Auth's
  `beforeRemoveMember` hook calls `removeOrgMember` on the organization's object, which ends their channel memberships
  and closes their sockets. Then Better Auth deletes the `member` row. If either step fails, removing the person again
  finishes the job. If they were the only owner of a channel, its longest-standing member takes over. Signing out does
  not close sockets held by the same account elsewhere.
- **The object remembers which membership ended.** A connection can pass the Worker's check just before the `member` row
  is deleted. So the Worker sends the row's id along, and the object refuses the id it was told has ended. Inviting the
  person back creates a new row with a new id, so they get in again.
- **Leaving and deleting an organization are turned off** (`disabledPaths`). Better Auth does not run
  `beforeRemoveMember` for them, so they would leave open sockets behind. Make them call `removeOrgMember` too before
  enabling them.
- **A person appears in an organization's directory on their first visit**, when the node copies their name from the
  session. Until then they cannot be added to a private channel.
- **Presence means "has a socket open".** The node hears nothing between events, so it writes a row on connect and
  disconnect instead of tracking heartbeats.
- **The bucket is private.** Every download checks the session, the organization and the channel again, so a removed
  person loses the files too. Each one also wakes the object.
- **Only PNG, JPEG, GIF and WebP files show in the page.** Everything else is a download, because an SVG or HTML file
  can carry a script that would run as this site.
- **The object does not trust what a client says about a file.** A message names files by id. The object accepts only
  unsent files that its author uploaded to that channel, and takes the name, type and size from the upload.
- **Files are uploaded when you press Send.** If the message then fails, its files have no message. The first upload
  after an hour deletes them.
- **An open document or board keeps waking the object.** Each announces its caret or pointer every 15 seconds. The
  document starts closed so an idle organization can hibernate.
- **Everyone in the organization can open, rename and draw on every board**, also one mentioned only in a private channel.
  The message that mentions it stays private.
- **Board titles are unique**, because a mention is typed by title. Boards cannot be deleted.
- **Two people changing one shape at once keep one version.** Shapes are replaced whole, their text included. The
  document merges per character.
- **A board takes no images.** They would be stored in the document, which can hold 2 MB.
- **Excalidraw loads its drawing fonts from `esm.sh`.** Set `window.EXCALIDRAW_ASSET_PATH` to serve them yourself.
- **Only the open organization is live.** There are no unread counts for the others, because that would take a
  connection to each.
