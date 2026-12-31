---
"@parity/product-sdk-individuality": minor
"@parity/product-sdk": minor
---

`@parity/product-sdk-individuality` covers what happens to a player who misses games. `nextAbsenceSuspends` says whether the next absence suspends a member, and `afterAbsence` returns the participant as the chain stores them after one more. `resumePersonhoodTx` builds `Score.register(None)`, which restores a suspended person, and `readyToResume`, also a new field of `readRegistrationEligibility`, says when it passes. `unregisterTx` builds `Game.unregister`, which sits out a game after signing up for it. `readArchivedPlayer` reads the players the game set aside at score zero and the last block that refuses to remove them, and `readRingMembership` reads whether the root of a personhood ring covers a member key yet.
