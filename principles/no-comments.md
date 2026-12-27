# No Comments

Most comments rot, repeat the code, or apologize for a design that should be fixed.

Keep only three kinds of comments:

- Required license or copyright headers.
- Public API documentation read by doc tools or external callers.
- Unchangeable external vendor, hardware, kernel, protocol, or platform constraints that local code cannot enforce.

Delete narration, section banners, divider bars, restated signatures, commented-out code, and warning sermons.

When a comment explains a tricky internal rule, do not leave the prose behind:

- Rename the symbol or extract a clear helper so the intent reads directly.
- Encode the constraint in types, visibility, assertions, linters, or tests.

Lint and type suppressions count as debt. Fix the underlying error when practical; otherwise tie the suppression to an explicit external constraint.
