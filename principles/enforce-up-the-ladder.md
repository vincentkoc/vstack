# Enforce Up the Ladder

Put every invariant at the highest layer that can enforce it cheaply and automatically.

Ladder, strongest to weakest:

1. Types, schemas, and compiler checks make invalid states fail to build.
2. Linters and static analysis catch banned patterns across the whole repo on every diff.
3. Property and differential tests verify rules across wide input spaces without hand-picked blind spots.
4. End-to-end tests verify real caller paths, serialization, permissions, and integrations.
5. Unit tests pin small deterministic behaviors and edge cases that higher layers cannot express.

Comments and team conventions sit below the ladder. They remind readers but stop nothing from shipping.

When you write a warning comment or review note, ask whether a type, schema, lint rule, or automated test can reject the bug instead.

Move enforcement down only when the higher layer cannot express the rule or costs more than the risk it prevents. Keep lower-layer tests focused on what higher layers leave uncovered.
