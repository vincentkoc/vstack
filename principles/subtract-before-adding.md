# Subtract Before Adding

Before adding a helper, option, wrapper, cache, or fallback, look for something to remove.

Every extra path multiplies the code readers must trace, the tests CI must run, and the places bugs can hide.

Start by checking:

- Unused code, flags, shims, and compatibility branches whose callers are gone.
- Duplicate logic that can collapse into one existing owner.
- Speculative configurability built for callers that do not exist.
- Workarounds left behind after an upstream bug was fixed.

Prefer a smaller diff that deletes a whole branch of complexity over a larger diff that wraps old behavior in a new abstraction.

If you must add a replacement path, migrate callers and delete the dead path in the same change whenever the contract allows it. Do not leave two active ways to do the same job without a named rollout boundary.
