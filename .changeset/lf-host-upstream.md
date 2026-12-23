---
'@nerima-games/mx-gameplay': minor
---

- Redstone components are placed with a facing: `piston`, `sticky_piston`, `repeater`, `comparator`, `observer`, `dispenser`, `dropper`, `hopper`, and a `redstone_torch` clicked onto the side of a block that can hold it (otherwise it goes on the floor). Breaking that block removes the torch. Placing them now needs `PlacementRequest.targeting` and a block state world port. Right-clicking a repeater cycles its delay and a comparator its mode, so `BlockUseOutcome` has two new tags.
- Blazes and wither skeletons spawn naturally only inside Nether fortresses, and the fortress spawner spawns blazes. Fortress spawns take free hostile population slots before other mobs, and the spawner ignores the difficulty population cap: only its limit of six blazes nearby applies.
- `GeneratedWorldOptions.recipeTable` sets the crafting table of a generated world.
- `HostileMobSnapshot.heldItem`: a melee attack by a mob holding an axe disables the player's shield.
