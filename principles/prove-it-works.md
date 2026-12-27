# Prove It Works

Code that compiles or looks right is not verified. Verify the actual behavior on the exact revision you plan to ship.

A valid proof binds four facts together:

- Exact revision or commit SHA under test.
- Exact command, input, or manual action executed.
- Observed output, including failures, skips, and exit status.
- Unverified surfaces that were not tested.

Re-run affected checks after any code change. Results from an earlier commit do not qualify a new head.

Exercise real boundaries where feasible: run the built CLI, hit the actual UI flow, trigger the failure path, and inspect the live state after a write.

A mock proves only the boundary it simulates. State plainly what a test covered and what remains unverified instead of implying full coverage.
