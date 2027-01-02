# Wixie on Purdi’s Windows laptop

Start with Josh’s current site. Change website selects Purdi’s future HTTPS
repository and remembers it after successful setup. Key storage by repository
so each keeps its own drafts, ledger and clones. Check fetch and push URLs.

## Launch and lifetime
Ship an allowlisted archive with the editor bundles and server, without machine state.
One launcher starts the server on IPv4 loopback, opens the editor after readiness,
and runs ordinary interactive Claude Code in a persistent site checkout. Keep data
outside the extracted package. Keep the server available until the owner stops it.
Use an unpredictable browser session, exact Host and origin checks, and exclude
hosted chat, private server and operations endpoints. Leave hosted auth unchanged.

## Changes and publication
Use the site's GitHub main branch as the existing upstream editing lane. Claude
works in its own clone. Ask before sending changes to main, never push wixy-live
from Claude. Wixie fetches main, overlays visual edits, validates and publishes
through its existing pipeline. Only Publish moves the Pages branch. Use the
owner's Git sign-in, unique laptop tags, and fast-forward sync. Stop on conflicts
and keep local work. Never ship a token, site data or an operator profile.

## Packaging and proof
Check first run and relaunch, browser isolation, Claude working directory,
draft persistence, upstream edits, publish and existing tags with a temporary
Git origin. Verify the archive from a path with spaces. Document first sign-in,
shutdown, updates and recovery. No production write during testing.
