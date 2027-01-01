"""Owned fixtures exercise the executable-release boundary, never a real app."""
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from native_open_test import OpenFixture
from src.native.owner_open import open_application
from src.native.owner_open_helper import main as helper_main
from src.native.session import SessionError, OpeningDeliveryUncertain


class GateHandshakeTests(OpenFixture):
    def setUp(self):
        super().setUp()
        self.control.configure(mode="full")

    def test_missing_plugin_refuses_before_helper_launch(self):
        original = self.exchange
        self.session.transport._exchange = lambda command: "unknown request" if command.startswith("ghost-opening") else original(command)
        with self.assertRaisesRegex(SessionError, "no application was launched"):
            open_application(self.session, {"workspace": 4, "argv": ["/usr/bin/true"]})
        self.assertFalse(self.launched)
        self.assertEqual(list(self.directory.glob("release-*")), [])

    def test_prepare_failure_never_launches_helper_or_releases_executable(self):
        for reply in ("unknown request", "ok", "refused"):
            with self.subTest(reply=reply):
                original = self.exchange
                self.session.transport._exchange = lambda command: reply if command.startswith("ghost-opening prepare") else original(command)
                with self.assertRaisesRegex(SessionError, "no application was launched"):
                    open_application(self.session, {"workspace": 4, "argv": ["/usr/bin/true"]})
                self.assertFalse(self.launched)
                self.assertEqual(list(self.directory.glob("release-*")), [])

    def test_bind_refusal_or_lost_reply_never_releases_executable(self):
        for reply in ("unknown request", "refused", TimeoutError("lost bind reply")):
            with self.subTest(reply=reply):
                original = self.exchange
                def exchange(command):
                    if command.startswith("ghost-opening bind"):
                        if isinstance(reply, Exception):
                            raise reply
                        return reply
                    return original(command)
                self.session.transport._exchange = exchange
                with self.assertRaises(OpeningDeliveryUncertain):
                    open_application(self.session, {"workspace": 4, "argv": ["/usr/bin/true"]})
                self.assertTrue(self.launched)
                self.assertFalse(Path(self.spec["gate"]).exists())
                self.assertFalse(any(self.directory.glob("open-*.json")))
                self.launched = False

    def test_release_is_complete_only_after_exact_binding_acknowledgement(self):
        original = self.exchange
        bound = False
        token = None
        def exchange(command):
            nonlocal bound, token
            if command.startswith("ghost-opening bind"):
                parts = command.split()
                token = parts[2]
                self.assertEqual(parts[5], "orbit-open-" + token + ".scope")
                self.assertFalse(Path(self.spec["gate"]).exists())
                self.assertTrue(any(self.directory.glob("open-*.json")))
                bound = True
            return original(command)
        self.session.transport._exchange = exchange
        rename = os.rename
        def publish(source, destination):
            self.assertTrue(bound)
            self.assertFalse(Path(destination).exists())
            self.assertEqual(Path(source).read_text(), token)
            self.assertEqual(Path(source).stat().st_mode & 0o777, 0o600)
            rename(source, destination)
        with patch("src.native.owner_open.os.rename", side_effect=publish):
            result = open_application(self.session, {"workspace": 4, "argv": ["/usr/bin/true"]})
        self.assertTrue(result["opened"])
        self.assertEqual(result["applicationLifetime"], "owner")
        self.assertFalse(any(command.startswith(("dispatch focus", "dispatch workspace", "dispatch movecursor")) for command in self.commands))

    def test_admission_rejection_precedes_prepare_and_launch(self):
        self.admission.side_effect = SessionError("active singleton refused")
        with self.assertRaisesRegex(SessionError, "active singleton"):
            open_application(self.session, {"workspace": 4, "argv": ["/usr/bin/true"]})
        self.assertFalse(self.launched)
        self.assertFalse(any(command.startswith("ghost-opening prepare") for command in self.commands))


class HelperGateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="orbit-owned-gate-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.token = "a" * 32
        self.unit = "orbit-open-" + self.token + ".scope"
        self.group = f"/user.slice/user-{os.getuid()}.slice/user@{os.getuid()}.service/app.slice/{self.unit}"
        self.spec = self.root / "spec.json"
        self.gate = self.root / ("release-" + self.token)
        self.receipt = self.root / "receipt.json"
        admission = patch("src.native.owner_open_helper.require_direct_launch")
        self.admission = admission.start()
        self.addCleanup(admission.stop)
        self.write_spec()
        read_text = Path.read_text
        self.group_reads = 0
        def read(path, *args, **kwargs):
            if str(path) == "/proc/self/cgroup":
                self.group_reads += 1
                return "0::" + self.group + "\n"
            return read_text(path, *args, **kwargs)
        reader = patch.object(Path, "read_text", read)
        reader.start()
        self.addCleanup(reader.stop)
        execute = patch("src.native.owner_open_helper.os.execve")
        self.execute = execute.start()
        self.addCleanup(execute.stop)
        execv = patch("src.native.owner_open_helper.os.execv")
        self.execv = execv.start()
        self.addCleanup(execv.stop)

    def write_spec(self, expires=None):
        self.spec.write_text(json.dumps({"argv": ["/owned-fixture-not-executed"], "receipt": str(self.receipt),
            "gate": str(self.gate), "activationToken": self.token, "scope": self.unit,
            "expires": expires if expires is not None else time.time() + 10}))
        self.spec.chmod(0o600)

    def release(self, token=None):
        self.gate.write_text(self.token if token is None else token)
        self.gate.chmod(0o600)

    def assert_refused(self, pattern):
        with self.assertRaisesRegex((RuntimeError, OSError), pattern):
            helper_main(str(self.spec), scoped=True)
        self.execute.assert_not_called()
        self.execv.assert_not_called()

    def test_receipt_precedes_release_and_exec_preserves_original_environment(self):
        def wait(_):
            self.assertEqual(len(json.loads(self.receipt.read_text())), 2)
            self.execute.assert_not_called()
            self.release()
        with patch("src.native.owner_open_helper.time.sleep", side_effect=wait):
            helper_main(str(self.spec), scoped=True)
        self.execute.assert_called_once()
        args = self.execute.call_args.args
        self.assertEqual(args[:2], ("/owned-fixture-not-executed", ["/owned-fixture-not-executed"]))
        self.assertEqual(args[2], {**os.environ, "XDG_ACTIVATION_TOKEN": self.token, "DESKTOP_STARTUP_ID": self.token})
        self.assertEqual(self.group_reads, 3)

    def test_target_appearing_between_initial_scan_and_gate_refuses_before_exec(self):
        from src.native.opening_admission import LaunchAdmissionError, require_direct_launch
        target = self.root / "original-app"
        target.write_bytes(b"\x7fELFfixture")
        proc = self.root / "proc"
        proc.mkdir()
        value = json.loads(self.spec.read_text())
        value["argv"] = [str(target)]
        self.spec.write_text(json.dumps(value))
        self.admission.side_effect = lambda executable, registered: require_direct_launch(executable, registered, proc)
        self.admission(str(target), None)  # initial empty inventory
        def wait(_):
            self.assertTrue(self.receipt.exists())
            entry = proc / "123"
            entry.mkdir()
            (entry / "stat").write_text("123 (owned singleton) " + " ".join(["S"] + ["0"] * 18 + ["10"]))
            (entry / "exe").symlink_to(target)
            self.release()
        with patch("src.native.owner_open_helper.time.sleep", side_effect=wait):
            with self.assertRaises(LaunchAdmissionError) as caught:
                helper_main(str(self.spec), scoped=True)
        self.assertEqual(caught.exception.code, "ACTIVE_EXECUTABLE")
        self.assertEqual(caught.exception.pids, (123,))
        self.assertEqual(self.admission.call_count, 2)
        self.execute.assert_not_called()
        self.execv.assert_not_called()

    def test_admission_scan_expiry_refuses_before_exec(self):
        self.write_spec(expires=105)
        self.release()
        clock = [100]
        self.admission.side_effect = lambda *_: clock.__setitem__(0, 106)
        with patch("src.native.owner_open_helper.time.time", side_effect=lambda: clock[0]):
            self.assert_refused("deadline")
        self.admission.assert_called_once()

    def test_admission_scan_cancellation_refuses_before_exec(self):
        self.release()
        self.admission.side_effect = lambda *_: self.spec.unlink()
        self.assert_refused("cancelled")
        self.admission.assert_called_once()

    def test_admission_scan_scope_change_refuses_before_exec(self):
        self.release()
        self.admission.side_effect = lambda *_: setattr(self, "group", "/user.slice/unrelated.scope")
        self.assert_refused("left its exact launch scope")
        self.admission.assert_called_once()

    def test_missing_release_expires_without_exec(self):
        self.write_spec(expires=105)
        with patch("src.native.owner_open_helper.time.time", side_effect=[100, 106]):
            self.assert_refused("deadline")
        self.assertTrue(self.receipt.exists())

    def test_release_arriving_after_expiry_does_not_bypass_deadline(self):
        self.write_spec(expires=105)
        self.release()
        with patch("src.native.owner_open_helper.time.time", side_effect=[100, 106]):
            self.assert_refused("deadline")

    def test_cancelled_spec_while_waiting_never_executes(self):
        def cancel(_): self.spec.unlink()
        with patch("src.native.owner_open_helper.time.sleep", side_effect=cancel):
            self.assert_refused("cancelled")

    def test_cancelled_spec_with_ready_gate_never_executes(self):
        original = os.link
        def publish(source, destination):
            original(source, destination)
            self.spec.unlink()
            self.release()
        with patch("src.native.owner_open_helper.os.link", side_effect=publish):
            self.assert_refused("cancelled")

    def test_changed_scope_after_receipt_never_executes(self):
        def move(_):
            self.release()
            self.group = "/user.slice/unrelated.scope"
        with patch("src.native.owner_open_helper.time.sleep", side_effect=move):
            self.assert_refused("left its exact launch scope")

    def test_foreign_scope_refuses_before_receipt(self):
        self.group = "/user.slice/unrelated.scope"
        self.assert_refused("outside its exact launch scope")
        self.assertFalse(self.receipt.exists())

    def test_wrong_release_token_refuses(self):
        self.release("b" * 32)
        self.assert_refused("identity is invalid")

    def test_symlink_release_refuses_without_following_target(self):
        target = self.root / "owned-target"
        target.write_text(self.token)
        target.chmod(0o600)
        self.gate.symlink_to(target)
        self.assert_refused("symbolic links")

    def test_substituted_inode_is_validated_not_the_prior_path(self):
        self.release()
        original = os.open
        def swap(path, flags, *args, **kwargs):
            if path == self.gate:
                self.gate.unlink()
                self.release("b" * 32)
            return original(path, flags, *args, **kwargs)
        with patch("src.native.owner_open_helper.os.open", side_effect=swap):
            self.assert_refused("identity is invalid")

    def test_unscoped_entry_executes_only_scope_helper_not_application(self):
        helper_main(str(self.spec))
        self.execute.assert_not_called()
        self.execv.assert_called_once()
        argv = self.execv.call_args.args[1]
        self.assertIn("--slice=app.slice", argv)
        self.assertIn("--unit=" + self.unit, argv)
        self.assertEqual(argv[-2:], ["--scoped", str(self.spec)])
        self.assertNotIn("/owned-fixture-not-executed", argv)
        self.assertFalse(self.receipt.exists())


if __name__ == "__main__": unittest.main()
