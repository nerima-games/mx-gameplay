---
"@nerima-games/mx-gameplay": minor
---

Apply Absorption before player health damage. Projectile damage now respects Resistance and Fire Resistance. Pass `statusEffectsOwnerId` to `makeGameplayFrameStateForOwner` to enable Absorption for starvation and survival-hunger runtime damage. TNT `Explosion` events now report damage after armor and Resistance (previously before mitigation).

**Breaking:** the fire stage now applies `FireContact` damage to player vitals; hosts that subtract `FireContact` damage from health must stop, or the damage is applied twice. `FireContact` events report the amount after armor and Resistance and before Absorption, so use them for notification only.

The no-argument `makeGameplayFrameState` does not enable Absorption; use `makeGameplayFrameStateForOwner` with `statusEffectsOwnerId` to enable it.
