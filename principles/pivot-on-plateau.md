# Pivot on Plateau

Do not repeat the same failing command, tweak, or search expecting a different result.

Set a small budget for iterations on one hypothesis. If two or three grounded attempts fail to move the measurement or clarify the cause, stop and re-examine your assumptions.

When stalled:

1. Check the first actionable failure instead of chasing downstream symptoms.
2. Verify basic premises: host, revision, config, binary path, cached artifact, and whether the changed code ran at all.
3. Switch the angle: add a narrow probe, compare against a known-good case, inspect the owning module, or shrink the reproduction.
4. Drop the approach if a simpler path or different owner layer solves the problem directly.
5. Report the exact blocker and missing evidence when no grounded next move remains.

Time spent looping on a dead hypothesis burns context and hides the real cause. Changing strategy is progress when evidence says the current path has stalled.
