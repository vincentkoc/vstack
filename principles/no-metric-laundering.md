# No Metric Laundering

A number only counts if it measures the real goal under conditions that prevent accidental cheating.

Common ways metrics get laundered:

- Changing the workload, corpus, or baseline mid-comparison.
- Dropping slow, failing, retrying, or timed-out samples without counting them.
- Reporting the single fastest trial instead of median, min-max range, and trial count.
- Running baseline and candidate sequentially when thermal, cache, or host load drifts.
- Optimizing a microbenchmark or proxy metric while real end-to-end work stays flat.
- Timing dead, cached, or skipped work without verifying the output.

Always freeze the workload, interleave baseline and candidate runs, report explicit error counts, check arithmetic limits against hardware ceilings, and verify the timed work actually executed.

When measurements overlap inside the noise range, report inconclusive rather than claiming a win.
