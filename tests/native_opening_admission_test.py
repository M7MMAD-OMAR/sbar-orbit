"""Opening inventory must never guess executable identity from process labels."""
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import os
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.native.opening_admission import LaunchAdmissionError, require_direct_launch


class AdmissionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.proc = self.root / "proc"
        self.proc.mkdir()
        self.target = self.root / "original-app"
        self.target.write_bytes(b"\x7fELFfixture")
        self.other = self.root / "unrelated-app"
        self.other.write_bytes(b"\x7fELFfixture")

    def process(self, pid, executable=None, generation=10, state="S"):
        entry = self.proc / str(pid)
        entry.mkdir()
        # Parenthesized comm may contain spaces and parentheses.
        fields = [state] + ["0"] * 18 + [str(generation)]
        (entry / "stat").write_text(f"{pid} (unrelated ) app) " + " ".join(fields))
        (entry / "cmdline").write_bytes(b"unrelated-app\0")
        if executable is not None:
            (entry / "exe").symlink_to(executable)
        return entry

    def refuse(self, code, **kwargs):
        with self.assertRaises(LaunchAdmissionError) as caught:
            require_direct_launch(self.target, proc_root=self.proc, **kwargs)
        self.assertEqual(caught.exception.code, code)
        self.assertFalse(caught.exception.launched)
        return caught.exception

    def deny_exe(self, entry):
        original = Path.stat
        def stat(path, *args, **kwargs):
            if path == entry / "exe":
                raise PermissionError("owned non-dumpable process")
            return original(path, *args, **kwargs)
        return patch.object(Path, "stat", stat)

    def test_readable_unrelated_process_is_excluded_by_inode(self):
        self.process(11, self.other)
        require_direct_launch(self.target, proc_root=self.proc)

    def test_unrelated_inaccessible_process_is_explicit_capability_refusal(self):
        entry = self.process(11, self.other)
        with self.deny_exe(entry):
            error = self.refuse("PROCESS_IDENTITY_UNAVAILABLE")
        self.assertEqual(error.pids, (11,))

    def test_inaccessible_target_cannot_hide_behind_unrelated_name(self):
        entry = self.process(11, self.target)
        with self.deny_exe(entry):
            self.refuse("PROCESS_IDENTITY_UNAVAILABLE")

    def test_denied_entry_does_not_mask_known_active_target(self):
        entry = self.process(11, self.other)
        self.process(12, self.target)
        with self.deny_exe(entry):
            error = self.refuse("ACTIVE_EXECUTABLE")
        self.assertEqual(error.pids, (12,))

    def test_exact_hard_link_identity_is_active(self):
        alias = self.root / "alias"
        os.link(self.target, alias)
        self.process(11, alias)
        self.refuse("ACTIVE_EXECUTABLE")

    def test_same_basename_different_inode_is_not_target(self):
        folder = self.root / "different"
        folder.mkdir()
        other = folder / self.target.name
        other.write_bytes(self.target.read_bytes())
        self.process(11, other)
        require_direct_launch(self.target, proc_root=self.proc)

    def test_process_disappearing_during_sample_is_ignored(self):
        self.process(11, self.target)
        with patch("src.native.opening_admission._generation", side_effect=[(11, 10), None]):
            require_direct_launch(self.target, proc_root=self.proc)

    def test_pid_reuse_must_not_approve_an_unrelated_executable_sample(self):
        self.process(11, self.other)
        with patch("src.native.opening_admission._generation", side_effect=[(11, 10), (11, 20)]):
            self.refuse("PROCESS_IDENTITY_UNAVAILABLE")

    def test_missing_exe_of_live_process_is_not_process_exit(self):
        self.process(11)
        self.refuse("PROCESS_IDENTITY_UNAVAILABLE")

    def test_missing_generation_and_zombie_do_not_block(self):
        self.process(11, self.target, state="Z")
        entry = self.process(12)
        (entry / "stat").unlink()
        require_direct_launch(self.target, proc_root=self.proc)

    def test_inaccessible_stat_is_not_silently_excluded(self):
        entry = self.process(11, self.target)
        original = Path.read_text
        def read(path, *args, **kwargs):
            if path == entry / "stat":
                raise PermissionError("hidden stat")
            return original(path, *args, **kwargs)
        with patch.object(Path, "read_text", read):
            self.refuse("PROCESS_IDENTITY_UNAVAILABLE")

    def test_active_registered_dbus_server_refuses_before_inventory(self):
        registered = SimpleNamespace(verify=lambda: True)
        with patch.object(Path, "iterdir", side_effect=AssertionError("must not inventory")):
            self.refuse("ACTIVE_APPLICATION_SERVER", registered=registered)

    def test_inactive_registered_server_still_requires_process_inventory(self):
        self.process(11, self.target)
        self.refuse("ACTIVE_EXECUTABLE", registered=SimpleNamespace(verify=lambda: False))

    def test_scripts_and_dispatchers_remain_unverified(self):
        self.target.write_bytes(b"#!/bin/sh\nexec original-app")
        self.refuse("UNVERIFIED_LAUNCHER")
        for name in ("env", "gio", "flatpak", "python3.14", "bun", "bash"):
            with self.subTest(name=name):
                target = self.root / name
                target.write_bytes(b"\x7fELFfixture")
                with self.assertRaises(LaunchAdmissionError) as caught:
                    require_direct_launch(target, proc_root=self.proc)
                self.assertEqual(caught.exception.code, "UNVERIFIED_LAUNCHER")

    def test_target_replaced_during_inventory_is_not_admitted(self):
        original = Path.iterdir
        def entries(path):
            if path == self.proc:
                replacement = self.root / "replacement"
                replacement.write_bytes(b"\x7fELFreplacement")
                replacement.replace(self.target)
            return original(path)
        with patch.object(Path, "iterdir", entries):
            self.refuse("EXECUTABLE_IDENTITY_CHANGED")

    def test_inaccessible_exe_disappearing_process_is_not_ambiguous(self):
        entry = self.process(11, self.target)
        with self.deny_exe(entry), patch("src.native.opening_admission._generation", side_effect=[(11, 10), None]):
            require_direct_launch(self.target, proc_root=self.proc)

    def test_missing_inventory_is_fail_closed(self):
        self.proc.rmdir()
        self.refuse("PROCESS_INVENTORY_UNAVAILABLE")

    def test_malformed_generation_is_fail_closed(self):
        entry = self.process(11, self.other)
        (entry / "stat").write_text("bad stat")
        self.refuse("PROCESS_INVENTORY_UNAVAILABLE")


if __name__ == "__main__":
    unittest.main()
