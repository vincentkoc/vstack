# Guard the Context Window

Context is finite and every extra line competes with the facts that matter.

Before reading or pasting data into a session or prompt:

- Search narrowly by symbol, filename, or line range instead of dumping whole directories or logs.
- Summarize completed checks to their outcome, revision, and key numbers; keep raw dumps in files when needed.
- Pass delegated workers only the goal, scope, inputs, constraints, and expected output, not the full conversation history.
- Keep recurring rules short and atomic so they stay scannable under pressure.
- Load detailed references only when the current step actually needs them.

Long, noisy context degrades recall and encourages sloppy edits. Trim repeated instructions, stale tool output, and redundant restatements early.

When truncating output, preserve the failure line, exact path, and command context so you do not have to re-run just to recover what broke.
