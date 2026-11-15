# zara-craft — project notes

A browser voxel game (forked from the boxy engine) with **Zara** as a
companion player. Static, client-side only → deploys to GitHub Pages.

## Hard rules
- **Static only.** No build step, no server. ES modules + an importmap for
  `three` (CDN). Everything must work when served as plain files.
- **GitHub Pages compatible:** relative paths only, keep `.nojekyll`, no CNAME
  unless a custom domain is actually wanted.
- **Zara is local-only (for now):** no network calls, no API keys, no secrets,
  no `eval`/`Function`. Chat text reaches the DOM via `textContent` only (never
  `innerHTML`), input length-capped.

## Layout
- `index.html` — markup, styles, importmap, Zara chat box (`#zaralog`/`#zarachat`/`#zarainput`)
- `game.js` — engine glue: scene, player, world, the `animate()` loop, input.
  Zara is wired here: `createZara(scene, hooks)`, `zara.update(dt, player)` in
  the loop, **B** = `zara.toggle(player)`, **T** = `openZaraChat()`.
- `js/zara.js` — the companion. `createZara(scene, hooks)` →
  `{ update, toggle, command, say, active }`. State machine: follow / come /
  stop / wander / mine. Physics (gravity, step-hop, ground-snap) + a walk-cycle
  animation, all local. Hooks: `name`, `say`, `onBreak(x,y,z,id)`.
- `js/` — engine modules: world (getBlock/setBlock), mesher, blocks (BLOCKS/AIR),
  player, mobs, avatars, inventory, crafting, net (PeerJS), noise, sky, particles.

## Roadmap
- Phase 1 (done): companion avatar + follow/come/stop/wander/mine via chat.
- Phase 2 (done): build, fight/guard, small A* pathing (`findPath` in `js/zara.js`), instant threat reflex,
  low-HP fallback + slow regen, unstick and catch-up teleport, face-shaded avatar with day/night tint.
- Next: swimming, door/ladder awareness, building where you point.
- Later (optional): an LLM "brain" that picks high-level goals and calls
  `zara.command(...)` — the executor stays the same. Keep it opt-in + keyless.
