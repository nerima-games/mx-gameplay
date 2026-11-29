---
"@nerima-games/mx-gameplay": minor
---

Apply Absorption before player health damage. Projectile damage now respects Resistance and Fire Resistance. Pass `statusEffectsOwnerId` to `makeGameplayFrameStateForOwner` to enable Absorption for starvation and survival-hunger runtime damage. `FireContact` events report the amount before Absorption; hosts must treat them as already applied.
