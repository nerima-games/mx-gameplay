---
'@nerima-games/mx-gameplay': patch
---

Update the `@nerima-games/mc-sim` dependency to 0.18.1. The world commit coordinator now keeps its own copy of the stored player storage, so writing into a committed candidate or a read result no longer changes what it holds.
