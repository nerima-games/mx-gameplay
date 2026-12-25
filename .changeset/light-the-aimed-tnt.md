---
'@nerima-games/mx-gameplay': patch
---

Light the TNT the player points at, and let a blast light the TNT it reaches.

- `requestTargetedItemUse` uses the targeted cell when it holds TNT. Every other block still uses the adjacent cell.
- TNT caught in the blast of TNT, a creeper or a ghast fireball burns for 0.5 to 1.45 seconds and then explodes.
