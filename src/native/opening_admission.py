"""Refuse launches whose existing server cannot receive request-local pre-map rules."""
import os
from pathlib import Path

from .session import SessionError


class LaunchAdmissionError(SessionError):
    """A pre-launch capability refusal, not evidence that a launch was attempted."""

    def __init__(self, code, message, pids=()):
        self.code = code
        self.pids = tuple(pids)
        self.launched = False
        super().__init__(message + "; no application was launched")


def _generation(entry):
    """Read start time even for non-dumpable processes; names are not identity."""
    try:
        text = (entry / "stat").read_text()
        fields = text[text.rindex(")") + 2:].split()
        return None if fields[0] == "Z" else (int(entry.name), int(fields[19]))
    except (FileNotFoundError, ProcessLookupError):
        return None
    except (IndexError, ValueError) as error:
        raise OSError("Invalid process generation") from error


def require_direct_launch(executable, registered=None, proc_root=Path("/proc")):
    """This grants no existing process or client permission to move windows.

    This is a conservative inventory, not an atomic singleton reservation. The
    compositor still must reject every window without request-local provenance.
    An unreadable same-user executable cannot be excluded by its mutable name,
    command line or cgroup. Report that missing capability instead of launching.
    """
    if registered is not None and registered.verify():
        raise LaunchAdmissionError("ACTIVE_APPLICATION_SERVER", "Pre-map forwarding is unavailable for an active application server. Hand off its existing window instead")
    try:
        target = Path(executable).resolve(strict=True)
        with target.open("rb") as stream:
            native = stream.read(4) == b"\x7fELF"
            identity = os.fstat(stream.fileno())
    except OSError as error:
        raise LaunchAdmissionError("EXECUTABLE_IDENTITY_UNAVAILABLE", "Application executable identity is unavailable") from error
    # Scripts and generic dispatchers can forward to an unrelated existing
    # executable. Their pre-map provenance is not implemented by this adapter.
    dispatchers = {"flatpak", "gtk-launch", "gio", "env", "sh", "bash", "dash", "zsh", "fish",
                   "python", "python3", "ruby", "perl", "node", "bun", "systemd-run"}
    if not native or target.name in dispatchers or target.name.startswith("python3."):
        raise LaunchAdmissionError("UNVERIFIED_LAUNCHER", "This launcher has no verified pre-map application identity. Use an exact original executable or hand off an existing window")
    uncertain = []
    try:
        entries = []
        for entry in Path(proc_root).iterdir():
            entries.append(entry)
            if len(entries) > 32768:
                raise LaunchAdmissionError("PROCESS_INVENTORY_LIMIT", "Application process inventory exceeded its limit")
        for entry in entries:
            if not entry.name.isdecimal():
                continue
            try:
                if entry.stat().st_uid != os.getuid():
                    continue
                before = _generation(entry)
                if before is None:
                    continue
                try:
                    running = (entry / "exe").stat()
                except (PermissionError, FileNotFoundError, ProcessLookupError):
                    # ENOENT on exe alone is not proof of process exit. A live
                    # process can have an unavailable exe after its main thread
                    # exits; a hidden executable can still be the target server.
                    if _generation(entry) is not None:
                        uncertain.append(int(entry.name))
                    continue
                after = _generation(entry)
                if after is None:
                    continue
                if before != after:
                    uncertain.append(int(entry.name))
                    continue
                if (running.st_dev, running.st_ino) == (identity.st_dev, identity.st_ino):
                    raise LaunchAdmissionError("ACTIVE_EXECUTABLE", "Pre-map forwarding is unavailable for an already running executable. Hand off its existing window instead", (int(entry.name),))
            except (FileNotFoundError, ProcessLookupError):
                continue
            except PermissionError:
                uncertain.append(int(entry.name))
        # Do not stop at an unrelated denied entry before checking known active
        # targets. Unknown entries remain blockers, even if comm looks unrelated.
        if uncertain:
            raise LaunchAdmissionError("PROCESS_IDENTITY_UNAVAILABLE", "Pre-map launch admission cannot exclude an active application server because process identity is unavailable", uncertain)
        current = target.stat()
        if (current.st_dev, current.st_ino) != (identity.st_dev, identity.st_ino):
            raise LaunchAdmissionError("EXECUTABLE_IDENTITY_CHANGED", "Application executable identity changed during admission")
    except OSError as error:
        raise LaunchAdmissionError("PROCESS_INVENTORY_UNAVAILABLE", "Application process inventory is unavailable") from error
