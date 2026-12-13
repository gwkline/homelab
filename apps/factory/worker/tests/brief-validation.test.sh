#!/bin/sh
# Exercise the exact Python embedded in the deployed entrypoint, offline.
set -eu
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
cd "$ROOT"
FIX="$(mktemp -d)"
trap 'rm -rf "$FIX"' EXIT
node --experimental-strip-types --input-type=module -e \
  'import { renderBriefSchema } from "./apps/factory/worker/brief.ts"; process.stdout.write(renderBriefSchema())' > "$FIX/generated.json"
node --experimental-strip-types --input-type=module -e \
  'import { renderBriefSchema } from "./apps/factory/worker/brief.ts"; process.stdout.write(renderBriefSchema())' > "$FIX/generated-again.json"
cmp "$FIX/generated.json" "$FIX/generated-again.json"
python3 - "$FIX" <<'PY'
import copy, json, pathlib, subprocess, sys

root = pathlib.Path.cwd()
fix = pathlib.Path(sys.argv[1])
schema = root / 'apps/factory/worker/brief.schema.json'
assert json.loads(schema.read_text()) == json.loads((fix / 'generated.json').read_text()), 'generated schema differs from checked-in schema'
entrypoint = (root / 'apps/factory/worker/entrypoint.sh').read_text()
validator = entrypoint.split('if ! python3 - "${SCHEMA}" "${BRIEF}" << \'EOF\'\n', 1)[1].split('\nEOF\n', 1)[0]
normal = {'run_id': 'run-1', 'repository': 'owner/repo', 'issue': {'number': 1, 'title': 'test'}}
repair = {'pr': 1, 'branch': 'fix', 'head_sha': 'a' * 40}
knowledge = {'status': 'ok', 'citations': [{'id': 'K1', 'title': 'title', 'text': 'text', 'source': {'kind': None, 'path': 'file', 'source_id': None, 'url': None}}], 'error': None, 'namespace': 'docs'}
cases = []
def case(name, expected, **fields):
    brief = copy.deepcopy(normal)
    brief.update(fields)
    cases.append((name, expected, brief))
case('normal', True)
case('null repair', True, repair=None)
case('valid repair', True, repair=repair)
case('valid knowledge', True, knowledge=knowledge)
for field, value in [('pr', 0), ('branch', ''), ('head_sha', 'bad'), ('pr', True), ('failing_logs', None)]:
    invalid = dict(repair, **{field: value})
    case('repair ' + field + ' ' + str(value), False, repair=invalid)
case('repair wrong type', False, repair='invalid')
case('repair missing field', False, repair={'branch': 'fix', 'head_sha': 'a' * 40})
for field in ('error', 'namespace'):
    for value in (None, 'value'):
        valid = copy.deepcopy(knowledge)
        valid[field] = value
        case('knowledge ' + field + ' ' + str(value), True, knowledge=valid)
    invalid = copy.deepcopy(knowledge)
    invalid[field] = 123
    case('knowledge ' + field, False, knowledge=invalid)
for field in ('kind', 'path', 'source_id', 'url'):
    for value in (None, 'value'):
        valid = copy.deepcopy(knowledge)
        valid['citations'][0]['source'][field] = value
        case('source ' + field + ' ' + str(value), True, knowledge=valid)
    invalid = copy.deepcopy(knowledge)
    invalid['citations'][0]['source'][field] = 123
    case('source ' + field, False, knowledge=invalid)
case('normal invalid issue', False, issue={'number': 0, 'title': 'test'})
case('normal invalid repository', False, repository='bad')
case('normal invalid run id', False, run_id='')
for name, expected, brief in cases:
    path = fix / 'brief.json'
    path.write_text(json.dumps(brief))
    result = subprocess.run(['python3', '-', str(schema), str(path)], input=validator, text=True, capture_output=True)
    if (result.returncode == 0) != expected:
        raise AssertionError(f'{name}: expected {expected}, exit {result.returncode}: {result.stderr}')
print(f'PASS: generated schema deterministic and {len(cases)} embedded validator cases')
PY
