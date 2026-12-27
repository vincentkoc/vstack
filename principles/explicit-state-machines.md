# Explicit State Machines

Represent multi-step lifecycles with one tagged union or enum, not separate booleans and nullable fields.

Three booleans create eight possible combinations even when only three are valid. Every new caller has to remember which combinations make sense, and every bug fix adds another defensive guard.

With an explicit state type:

- Invalid combinations cannot be constructed.
- Exhaustive pattern matching forces every caller to handle each state when a new one is added.
- Payload fields live only on the states where they actually exist.
- Transitions become named functions or match arms that show every allowed edge in one place.

Name terminal states and failure states directly, such as `idle`, `loading`, `ready`, and `failed`, instead of inferring them from `!done && error == null`.

When auditing a diff, flag structs with two or more correlated flags or optional fields whose presence depends on another field.
