---
'@nerima-games/mx-gameplay': minor
---

Let the autopilot search for what it cannot see and survive its first night on generated terrain.

- `AutopilotObservation` gains an optional `distant` view (blocks and entities in sight within 40 blocks).
- `AutopilotMemory` gains an optional `exploration`, and `AutopilotDecision` can give up with `SearchExhausted`.
