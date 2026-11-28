---
"@nerima-games/mx-gameplay": minor
---

Apply the vanilla critical-hit multiplier to melee attacks. The interactions stage used to pass `critical: false` to `prepareMeleeAttack`, so the 1.5x multiplier never applied.

`MeleeAttackRequest` gains an optional `motion` field with the attacker's `onGround`, `fallDistance`, `onClimbable`, `inWater`, `sprinting` and `passenger` state, which the host owns. `fallDistance` is a `MeleeFallDistance` (a finite number of at least 0, built with `MeleeFallDistanceSchema`). `TargetedPrimaryAttackOptions` gains `meleeMotion`, which `requestTargetedPrimaryAttack` copies into the request's `motion`. The stage adds blindness from the status effect state.

A swing is critical when `fallDistance` is above 0, the attacker is not on the ground, on a climbable, in water, blinded, a passenger or sprinting, the attack charge reaches `MIN_ATTACK_COOLDOWN_FOR_CRITICAL`, and the target is a living entity. The ender dragon never counts as one, because vanilla hits one of its non-living parts. These conditions match `Player#attack` in Java Edition 1.21.1 and 26.3. The charge threshold is unchanged; vanilla requires an attack strength above 0.9 where this package uses 0.848.

Omitting `motion` keeps the previous behaviour: the swing is never critical, so existing hosts are unaffected. A `motion` value that is malformed (a negative or non-finite `fallDistance`, a non-boolean flag, a missing key or an extra key) fails closed: the stage records an `InvalidMeleeTargetInput` failure with `field: 'motion'`, returns a failed melee result for the request and deals no damage. `MeleeTargetInputFailure['field']` widens from `'hitDistance'` to `'hitDistance' | 'motion'`.
