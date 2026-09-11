# Code review follow-up

Recorded on 2026-09-05.

## Deferred: isolate deck HTML

Deck previews and share pages currently use the application origin. Preview
iframes do not have a sandbox. A slide event handler can make API requests with
the viewer's session permissions.

Return to this before wider deployment. Evaluate a separate origin for deck
content and a restricted message interface for preview controls. Include
direct share pages, presentation windows, and export rendering in the review.
Ross deferred implementation on 2026-09-05.

## Accepted: client share responses

Client share responses include deck metadata and conversation history by
design. Ross confirmed this on 2026-09-05. Preserve this behaviour in route
refactors and regression tests.
