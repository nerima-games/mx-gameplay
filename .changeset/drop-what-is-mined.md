---
'@nerima-games/mx-gameplay': minor
---

Leave mined and harvested items in the world, and push every melee target back.

- Broken blocks and harvested crops drop their items in the middle of the cell. The items reach the inventory when the player picks them up, also when the inventory has room. Breaking a block needs the dropped-item owner, and a host must leave the items in that owner for them to fall and merge.
- Items float. An item that falls into water rises to the surface and rests there, where it can be picked up and merges with others.
- An item inside a solid block moves out through the nearest open side or top. A fully enclosed item rests there and falls again when the block is gone. It no longer records a motion failure every tick.
- Every melee hit knocks its target back. A sprinting hit is stronger than a standing hit, and each Knockback level adds to it.
