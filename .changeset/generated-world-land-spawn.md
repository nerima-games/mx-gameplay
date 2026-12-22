---
'@nerima-games/mx-gameplay': patch
---

Search for the nearest land column when `makeGeneratedWorld` is called without spawn coordinates, so underwater or obstructed origin columns no longer place the player in water or vegetation. Explicit spawn coordinates and the legacy fallback when no land is found within the bounded search stay unchanged.
