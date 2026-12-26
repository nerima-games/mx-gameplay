---
'@nerima-games/mx-gameplay': minor
---

Fluids break the blocks they flow into, and more damage follows the vanilla rules.

- Water and lava take the place of torches, plants, crops and the other blocks that mc-kernel marks `brokenByWaterFlow`. Water leaves their items in the world and lava destroys them. This release moves to mc-kernel 0.24.0, which takes that flag from vanilla. A host that forces an earlier mc-kernel also washes away cactus, sugar cane and pressure plates.
- A player who stands in fire burns even when no gameplay rule lit that fire, such as fire in a saved world.
- The Wither effect has its own damage cause, `wither`. Hosts that show a death reason need text for it.
- Protection reduces poison, Wither and Instant Damage, including the Harming potion a witch throws. Protection, Feather Falling and Resistance reduce ender pearl damage.
- `armorDamageWithEnchantments` accepts armour toughness as an optional last argument. Pass `armorToughnessForEquipment(equipment)`; omitting it keeps the previous result.
- `resolveSuffocationDamage` decides when a player whose eyes are inside a solid block takes damage. The host reads the blocks around the eyes and applies the result.
- `enchantmentSourcesForEquipment` is exported.
