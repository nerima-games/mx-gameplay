---
'@nerima-games/mx-gameplay': patch
---

Search for the nearest dry land column when `makeGeneratedWorld` is called without spawn coordinates, so underwater origin columns no longer place the player in water. Vegetation in the feet and head cells counts as dry land. Explicit spawn coordinates and the legacy fallback when no land is found within the bounded search stay unchanged.
