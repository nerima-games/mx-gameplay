---
'@nerima-games/mx-gameplay': patch
---

The progression bot no longer walks in a straight line toward its destination. It picks a route one cell at a time over the blocks it has seen: it can climb up to one block and drop up to three, goes around walls, water and lava, and reports arrival only when standing or swimming at the destination. Around a filled End portal frame it now stops at eight fixed points every 45 degrees, so that it sees every frame and then the portal inside.

A streamed headless runtime no longer deals damage for a drop of exactly three blocks that rounding error measured as slightly more.
