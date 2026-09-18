# Deck history

DeckHand creates a local Git repository on the `main` branch when it creates a
deck. The first commit captures the starting content. A duplicate starts a new
history; it does not copy the source deck's commits.

Existing decks get an initial baseline before their next agent run. DeckHand
does not replace an existing unmanaged Git repository. An operator must resolve
that case before agent editing can continue.

## Commits and identity

After a successful agent run, DeckHand commits the content if it changed. One
run means one user request, including all model and tool steps for that request.
An unchanged run creates no commit. Failed and canceled edits create no agent
commit. A Git failure during save restores that run's previous content, including
slides removed by manifest cleanup, and reports the failure.

DeckHand also commits changes that a user makes without the agent. A file-editor
save creates a version immediately. A visual editing session creates one version
when the user selects **Done editing**. DeckHand waits for pending visual saves
and media uploads before it creates that version. A session with no content
change does not create a version.

The commit author is the requesting user's name and email. DeckHand is the
committer. The identity comes from the authenticated request, not from the model
or request body. A shared edit uses the recorded share visitor's name, email,
and `share:<visitor-id>` identifier. Visitor details are self-reported; this does
not make them verified employee identities.

Commit messages contain a short edit summary and these fields:

- `DeckHand-User-Id`: Stable requester ID.
- `DeckHand-Change`: `initial`, `agent`, or `external`.
- `DeckHand-Run-Id`: Agent run ID, when the commit records an agent edit.

The raw user prompt is not copied into the commit message. A system-created
deck without a full user record uses its owner ID and a local placeholder email.

## Content boundary

Git tracks `deck.json`, `theme.css`, `slides/`, `assets/`, and `public/`.
This includes generated Tailwind CSS. It does not track runtime shell files,
platform metadata, chats, uploads, snapshots, dependencies, or hidden files.
Content symlinks are rejected. Hooks, clean filters, signing, and global Git
configuration are not used. No remote is configured and nothing is pushed.

The agent does not get a Git command or permission to edit `.git`. Git history
is not part of client share files, exports, or saved templates. Existing
snapshot and restore controls remain available.

## Browse and use versions

Select **History** beside **Edit deck**, or in the workbench toolbar. The drawer
shows each saved version's author, time, and summary. Select a version to preview
its slides. Mobile screens use a version selector instead of the timeline list.
Use **Load older versions** to fetch more history.

The preview reads immutable Git objects. It does not check out a branch or
change the working deck, share links, or exports. Only the trusted platform
runtime can execute scripts in the historical preview.

- **Return to current** closes history without changes.
- **Restore this version** asks for confirmation, then restores content through
  a new commit attributed to the requester. Later commits remain in history.
  Live share previews use the restored content. Published artifacts stay unchanged.
- **Create a copy from here** creates a private deck from the selected content.
  It has a new initial commit, no inherited collaborators, and no inherited share
  links. It has no merge relationship with the source deck.

Internal viewers can browse and preview. Editors can restore or create a copy.
Client share links do not provide history access. Restoration respects the edit
lock and rejects a stale request if either the current commit or working content
has changed since history was loaded. Refresh history to review the new state
before trying again. Copying a saved version does not require the source edit
lock, but cannot run during another active deck operation.

These endpoints use the same authenticated deck permissions:

- `GET /api/decks/:id/history?offset=0`
- `GET /api/decks/:id/history/:sha/preview/index.html`
- `POST /api/decks/:id/history/:sha/restore` with the history response's `revision`
- `POST /api/decks/:id/history/:sha/copy` with an optional `title`
- `POST /api/decks/:id/history/checkpoint` to finish a visual editing session

Version IDs must be full commit hashes reachable from that deck's `main` branch.
The API does not expose arbitrary Git objects or repository files.

## Changes outside the agent

DeckHand records app changes made without the agent as `external` commits. The
authenticated user is the commit author. This includes visual editing, file
editing, asset uploads, title changes, and snapshot restores.

Before each agent run, DeckHand also checks for content that is not yet in a
version. It records that content in a separate `external` commit. The user who
starts the operation is the author. This fallback handles content left after a
process interruption or a write made outside the app.

Deck operations use the existing per-deck lock. Run one app process per data
directory. Do not run concurrent manual Git writes in managed deck repositories.
Git and filesystem updates are not a crash-proof database transaction. After
a process crash, uncommitted content is captured as an external checkpoint on
the next run.

## Operations

Install Git 2.28 or later on the server. The Docker image installs Git.
Deck history stays in each workspace's `.git` directory. The existing data
backup includes these directories. Include them when moving a workspace.
History has no automatic retention limit, so allow storage for old assets.

To inspect a deck, replace the path below with its actual workspace path:

```sh
git -C /path/to/deck log --format=fuller
git -C /path/to/deck show HEAD
```

Do not change the managed branch, index, or repository configuration while
DeckHand is running.
