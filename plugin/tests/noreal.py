"""Imported by every test module: marks the process as a test run so ctt_autostart refuses to touch the real tray install."""
import atexit
import os
import shutil
import tempfile

os.environ["CTT_TESTING"] = "1"
os.environ["CODEX_HOME"] = os.path.join(os.path.dirname(os.path.abspath(__file__)), "no-codex-here")  # never this PC's own Codex logs
_data = tempfile.mkdtemp(prefix="ctt-test-")  # a test that forgets to replace a path must not write to this PC's own tracker folder
os.environ["CLAUDE_TOKEN_TRACKER_DIR"] = _data
atexit.register(shutil.rmtree, _data, True)
