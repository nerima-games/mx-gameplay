---
'@nerima-games/mx-gameplay': patch
---

Bots aim at the mob that stands in the way of a blow, eat while they wait for the night to pass, go for food when hurt with nothing to eat, make for nothing on the side of a mob they have just fled from, and leave their table and furnace standing when they make room.

`AutopilotIntent` has a new member, `{ _tag: 'Drop', location }`, to throw away the whole stack held there. Bots use it when their pack is nearly full, for nothing but the deepslate, dirt, netherrack and cobblestone they have more than enough of. Anything that handles every intent has to handle this one as well.
