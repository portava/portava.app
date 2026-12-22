"""One private shadow request on stdin. Emit only the retained public projection."""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from pde.common import PDEError
from pde.handoff import evaluate_proposal

try:
    job = json.load(sys.stdin)
    if 'funded_options' in job:
        from funded_options import compare_options
        outcome = compare_options(job['replan_whole_trail'], job['now'], job['funded_options'], job['node_limit'])
    elif 'replan_whole_trail' in job:
        from whole_trail import replan_reviewed_trail
        outcome = replan_reviewed_trail(job['replan_whole_trail'], job['now'])
    elif 'whole_trail' in job:
        from whole_trail import evaluate_whole_trail
        outcome = evaluate_whole_trail(job['whole_trail'], job['now'])
    else:
        outcome = evaluate_proposal(job['proposal'], [job['candidate']], job['context'], job['scenario'])
except PDEError as error:
    outcome = {'error': error.code}
except (KeyError, ValueError, TypeError, OverflowError):
    outcome = {'error': 'INVALID_TRUSTED_SCENARIO'}
print(json.dumps(outcome, allow_nan=False))
