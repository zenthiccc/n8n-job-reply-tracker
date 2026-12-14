# Classification results (milestone 2)

Run 2026-12-13 with `python3 scripts/classify_bridge.py classify samples/*.txt`, once with `AI_CLI=claude` (Claude Code 2.1.346) and once with `AI_CLI=agy`, each with its CLI's default model. All samples are synthetic.

**claude: 10/10 correct. agy: 10/10 correct.** Target was ≥ 9/10.

| Sample | Expected | claude | agy | Employer (claude) |
|---|---|---|---|---|
| `01-interview.txt` | interview | ✅ interview (0.97) | ✅ interview (0.99) | Brightloop Labs |
| `02-screening_question-onlinejobs.txt` | screening_question | ✅ screening_question (0.96) | ✅ screening_question (0.98) | Harbor Pixel Co. |
| `03-test_task.txt` | test_task | ✅ test_task (0.97) | ✅ test_task (0.99) | Quillstack |
| `04-rejection.txt` | rejection | ✅ rejection (0.98) | ✅ rejection (0.99) | Tidewater Analytics |
| `05-offer.txt` | offer | ✅ offer (0.97) | ✅ offer (0.99) | Northpeak |
| `06-other_job_reply.txt` | other_job_reply | ✅ other_job_reply (0.85) | ✅ other_job_reply (0.9) | LumenReach |
| `07-not_job_related-onlinejobs-alert.txt` | not_job_related | ✅ not_job_related (0.98) | ✅ not_job_related (0.99) | – |
| `08-not_job_related-auto-confirmation.txt` | not_job_related | ✅ not_job_related (0.97) | ✅ not_job_related (1) | – |
| `09-not_job_related-newsletter.txt` | not_job_related | ✅ not_job_related (0.98) | ✅ not_job_related (0.99) | – |
| `10-not_job_related-receipt.txt` | not_job_related | ✅ not_job_related (0.99) | ✅ not_job_related (1) | – |

Speed: about 6 s per email with claude, about 21 s with agy.

Rerun after any change to the prompt or schema in `scripts/classify_bridge.py`, and replace this table.
