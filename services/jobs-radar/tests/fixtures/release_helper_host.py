"""Run the real helper against the same private fake-Docker process fixture."""
import importlib.util
import json
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import subprocess
import release_commands as commands
from pathlib import Path
import sys

source = Path(sys.argv[1])
sys.argv = sys.argv[1:]
spec = importlib.util.spec_from_file_location('helper_under_test', source)
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)
original = helper.bounded

external = False


def invoke(args, **kwargs):
    global external
    # Only the hung daemon case needs a real child and process-group timeout.
    if commands.state.get('fail') == 'daemon_public_start' and args[:3] == ['docker', 'compose', 'up']:
        external = True
        return original([sys.executable, commands.__file__, *args], timeout=1)
    out, err = StringIO(), StringIO()
    with redirect_stdout(out), redirect_stderr(err):
        result = commands.run(args)
    return subprocess.CompletedProcess(args, result, out.getvalue(), err.getvalue())


helper.bounded = invoke
try:
    helper.main()
finally:
    if not external:
        commands.state_path.write_text(json.dumps(commands.state))
