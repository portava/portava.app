# Deliverable validation

Validated 26 December 2026.

- Python comparison utility: 33 tests passed in the final root verification.
- Empty input template: returned NOT_RUN with exit code 5, as intended.
- Independent review found two concrete edge cases; both were fixed and covered by focused regression tests: complete-run failure gates now take precedence over insufficient successful latency samples, and non-finite derived results are refused before JSON serialization.
- Markdown fenced blocks and local links were checked.
- The 10-row scorecard contains no claimed baseline or candidate values; all entries are NOT_RUN.
- The input template has data_origin=uncollected and contains no measured metrics.

These checks validate the delivered documents and comparison software. They do not measure, optimize, build, deploy or certify Rumazi. No app performance gain is asserted. The statistical utility supports only its documented independent-sample latency design; external evidence review, other measurement designs and correctness/resource gates remain required.

Final verification commands from the kit root:

```bash
python3 -m unittest discover -s tools -p 'test_compare_runs.py' -q
python3 tools/compare_runs.py examples/run.NOT_RUN.template.json examples/run.NOT_RUN.template.json
```
