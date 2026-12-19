import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


SHARED = Path(__file__).resolve().parents[1]
NODE = shutil.which("node") or ""


@unittest.skipUnless(NODE, "Node is required")
class CorepackPnpmGuardTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="corepack-guard-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.dist = self.root / "dist"
        self.dist.mkdir()
        # Test the same wrapper source with only the installed guard path
        # redirected to the checked-out implementation.
        source = (SHARED / "work-corepack-pnpm.cjs").read_text()
        installed = '"/usr/local/lib/work_resource_guard.py"'
        assert source.count(installed) == 1
        source = source.replace(installed, json.dumps(str(SHARED / "work_resource_guard.py")))
        self.entry = self.dist / "pnpm.js"
        self.entry.write_text(source)
        self.entry.chmod(0o755)
        self.original = self.dist / "pnpm-corepack-original.js"
        self.original.write_text(
            "#!/usr/bin/env node\n"
            "const fs = require('node:fs');\n"
            "const args = process.argv.slice(2);\n"
            "if (args[0] === 'run' && args[1] === 'sleep') {\n"
            "  fs.appendFileSync(process.env.EVENTS, 'start\\n');\n"
            "  setTimeout(() => fs.appendFileSync(process.env.EVENTS, 'end\\n'), 400);\n"
            "} else { process.stdout.write(JSON.stringify(args)); process.exitCode = 23; }\n"
        )
        self.original.chmod(0o755)
        self.link = self.root / "project-pnpm"
        self.link.symlink_to(self.entry)
        self.env = dict(os.environ, WORK_RESOURCE_GUARD="1", WORK_RESOURCE_SCOPE="work",
                        WORK_GUARD_PATH=str(self.root), WORK_BUILD_LOCK=str(self.root / "build.lock"),
                        WORK_GUARD_START_GIB="0.000001", WORK_GUARD_STOP_GIB="0.0000005",
                        WORK_GUARD_POLL_SECONDS="0.01", EVENTS=str(self.root / "events"))

    def test_personal_scope_preserves_argv_and_exit_without_guard(self):
        env = dict(self.env, WORK_RESOURCE_SCOPE="personal")
        args = ["run", "build", "space word", "quote'\"", "$(do-not-run)", ""]
        result = subprocess.run([NODE, str(self.link), *args], env=env, cwd=self.root,
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 23, result.stderr)
        self.assertEqual(json.loads(result.stdout), args)
        self.assertFalse((self.root / "build.lock").exists())

    def test_guarded_build_preserves_exact_argv_and_exit(self):
        args = ["run", "build", "space word", "quote'\"", "$(do-not-run)", ""]
        result = subprocess.run([NODE, str(self.link), *args], env=self.env, cwd=self.root,
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 23, result.stderr)
        self.assertEqual(json.loads(result.stdout), args)
        self.assertNotIn("do-not-run", result.stderr)

    def test_readonly_version_preserves_exit_and_does_not_take_lock(self):
        result = subprocess.run([NODE, str(self.link), "--version"], env=self.env, cwd=self.root,
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 23, result.stderr)
        self.assertEqual(json.loads(result.stdout), ["--version"])
        self.assertFalse((self.root / "build.lock").exists())

    def test_project_symlinks_serialize_real_processes(self):
        command = [NODE, str(self.link), "run", "sleep"]
        first = subprocess.Popen(command, env=self.env, cwd=self.root,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        second = subprocess.Popen(command, env=self.env, cwd=self.root,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        _, err1 = first.communicate(timeout=15)
        _, err2 = second.communicate(timeout=15)
        self.assertEqual(first.returncode, 0, err1.decode())
        self.assertEqual(second.returncode, 0, err2.decode())
        self.assertEqual((self.root / "events").read_text().splitlines(), ["start", "end", "start", "end"])

    def test_nested_pnpm_does_not_deadlock_an_outer_guard(self):
        guard = SHARED / "work_resource_guard.py"
        command = ["/usr/bin/python3", str(guard), "build", "--tool", "npm", "--",
                   NODE, str(self.link), "run", "sleep"]
        result = subprocess.run(command, env=self.env, cwd=self.root,
                                capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("nested build shares ancestor", result.stderr)
        self.assertEqual((self.root / "events").read_text().splitlines(), ["start", "end"])


if __name__ == "__main__":
    unittest.main()
