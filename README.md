# Zara-Craft

A small browser voxel game — just you and **Zara**, your companion player.

Boxy, local, no install. Build, mine, explore — and summon Zara to tag along
and help. Runs entirely in the browser (static files), so it deploys straight
to GitHub Pages.

## Play
- **WASD** move · double-tap **W** sprint · **SPACE** jump/swim · **SHIFT** sneak/fly-down
- **Left click** break · **Right click** place · **E** inventory
- **1–9 / wheel** select block · **F** fly · **M** mute · **[ ]** view distance · **ESC** pause

## Zara (your companion)
- **B** — summon / dismiss Zara
- **T** — talk to her, then type a command:
  - `follow` · `come` · `stop` · `wander`
  - `mine wood` · `mine stone` · `mine dirt` · `mine sand` (she fetches it and hands you the drops)

She's a real player-shaped avatar (not a box) with a walk cycle and a name tag.
The "brain" is a simple local keyword state machine — no network, no API key.
A future smart layer can drive the same `zara.command(...)` with goals.

## Run locally
ES modules need a server (not `file://`):
```bash
cd zara-craft
python -m http.server 8000
# open http://localhost:8000
```

## Deploy on GitHub Pages
1. Push to the repo.
2. **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `/ (root)`**.
3. Open `https://<user>.github.io/Zara-craft/`.

Pages-ready out of the box: Three.js loads via an **importmap → CDN** (no build
step), all paths are relative, and `.nojekyll` ensures every file is served
as-is.

## Structure
- `index.html` — page, styles, importmap, Zara chat UI
- `game.js` — main loop, input, world glue
- `js/zara.js` — the companion (avatar + follow/mine state machine)
- `js/` — engine: world, mesher, blocks, player, mobs, avatars, inventory, crafting, net, …
