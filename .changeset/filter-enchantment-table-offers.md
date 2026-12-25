---
'@nerima-games/mx-gameplay': minor
---

`generateEnchantmentTableOffersForItem` and `applyEnchantmentOffer` accept an optional `EnchantmentTableFilter`. An offer that contains a rejected enchantment keeps its costs and draws again from the accepted ones. Omitting the filter leaves offers unchanged.
