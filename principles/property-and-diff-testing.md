# Property and Diff Testing

Example-based tests only check the inputs you remembered to write down.

Use property tests when a rule should hold for every valid input:

- Round-trip encoding and decoding returns the original value.
- Canonicalization and formatting are idempotent.
- Parsers reject malformed input without crashing or hanging.
- State machines preserve invariants after any sequence of valid events.

Use differential tests when changing an implementation that must preserve behavior:

- Run the old path and new path on the same corpus of real or generated inputs.
- Compare structured outputs, error classes, and side effects, not only exit codes.
- Keep the failing seed or minimal counterexample as a permanent regression case.

Reach for these tests first on parsers, serializers, planners, schedulers, migrations, caching layers, and refactors.
