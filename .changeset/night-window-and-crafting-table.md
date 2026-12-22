---
'@nerima-games/mx-gameplay': minor
---

Hostile spawning, bed sleep and `dayPhase` now use mc-sim's clock: night is after 0.75 and before 0.25, dawn is 0.25, noon is 0.5 and dusk is 0.75. A new world allows hostile spawns after 540 seconds instead of 300. Hosts that shifted the displayed time to match the old window must remove the shift.

`resolveBlockUse` returns `OpenCraftingTable` for a crafting table, and using one completes the `open-crafting-table` goal stage. `useTargetedBlock` now opens the table instead of placing the held block against it. Exhaustive switches over `BlockUseOutcome` need the new case.
