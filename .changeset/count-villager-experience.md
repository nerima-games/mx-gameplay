---
'@nerima-games/mx-gameplay': minor
---

Give villagers trading experience and a level from 1 to 5.

- `Villager` gains an optional `experience` total. A save without it reads as 0.
- `villagerLevelProgress(villager)` returns the level and the progress within it for the trade screen.
- The offers do not change with the level yet.
