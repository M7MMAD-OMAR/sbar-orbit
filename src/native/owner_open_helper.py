"""Replace the compositor launch helper with the requested application."""
import json
import os
from pathlib import Path
import stat
import re
import sys
import time


# This file is also executed directly by the compositor, outside package mode.
if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    from src.native.opening_admission import require_direct_launch
    from src.native.launch_identity import registered_client
else:
    from .opening_admission import require_direct_launch
    from .launch_identity import registered_client


def main(path, scoped=False):
    path = Path(path)
    info = path.lstat()
    if (path.resolve() != path or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
            or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_size > 32768):
        raise RuntimeError("Invalid private application launch specification")
    spec = json.loads(path.read_text())
    receipt = Path(spec["receipt"])
    if receipt.parent != path.parent or not 0 < spec["expires"] - time.time() <= 15:
        raise RuntimeError("Expired or invalid application launch specification")
    if "gate" in spec:
        gate = Path(spec["gate"])
        if gate.parent != path.parent or gate.name != "release-" + spec.get("activationToken", ""):
            raise RuntimeError("Invalid application release gate")
        unit = spec.get("scope")
        if not isinstance(unit, str) or not re.fullmatch(r"orbit-open-[0-9a-f]{32}\.scope", unit):
            raise RuntimeError("Invalid original application scope")
        if not scoped:
            argv = ["/usr/bin/systemd-run", "--user", "--scope", "--quiet", "--collect", "--unit=" + unit,
                    "--slice=app.slice", "--expand-environment=no", "--", "/usr/bin/python3", str(Path(__file__).resolve()), "--scoped", str(path)]
            return os.execv(argv[0], argv)
        expected = f"/user.slice/user-{os.getuid()}.slice/user@{os.getuid()}.service/app.slice/{unit}"
        group = next((line[3:] for line in Path("/proc/self/cgroup").read_text().splitlines() if line.startswith("0::")), "")
        if group != expected:
            raise RuntimeError("Application helper is outside its exact launch scope")
    fields = Path(f"/proc/{os.getpid()}/stat").read_text().rsplit(")", 1)[1].split()
    temporary = receipt.with_name(receipt.name + ".writing")
    with temporary.open("x") as stream:
        os.fchmod(stream.fileno(), 0o600)
        json.dump([os.getpid(), int(fields[19])], stream)
        stream.flush()
        os.fsync(stream.fileno())
    os.link(temporary, receipt)
    temporary.unlink()
    if "gate" in spec:
        while not gate.exists():
            if not path.exists():
                raise RuntimeError("Application launch was cancelled")
            if time.time() >= spec["expires"]:
                raise RuntimeError("Application was not released before its launch deadline")
            time.sleep(0.01)
        # Read and validate the same inode, never follow a substituted symlink.
        descriptor = os.open(gate, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(descriptor) as stream:
            ready = os.fstat(stream.fileno())
            if (not stat.S_ISREG(ready.st_mode) or ready.st_uid != os.getuid() or ready.st_nlink != 1
                    or ready.st_mode & 0o077 or ready.st_size != 32 or stream.read(33) != spec["activationToken"]):
                raise RuntimeError("Application release identity is invalid")
        if not path.exists():
            raise RuntimeError("Application launch was cancelled")
        if time.time() >= spec["expires"]:
            raise RuntimeError("Application was not released before its launch deadline")
        group = next((line[3:] for line in Path("/proc/self/cgroup").read_text().splitlines() if line.startswith("0::")), "")
        if group != expected:
            raise RuntimeError("Application helper left its exact launch scope")
    if "cwd" in spec:
        os.chdir(spec["cwd"])
    environment = None
    if "activationToken" in spec:
        token = spec["activationToken"]
        if not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{32}", token):
            raise RuntimeError("Invalid original application activation token")
        environment = {**os.environ, "XDG_ACTIVATION_TOKEN": token, "DESKTOP_STARTUP_ID": token}
    if "scope" in spec and not scoped:
        if not isinstance(spec["scope"], str) or not re.fullmatch(r"orbit-open-[0-9a-f]{32}\.scope", spec["scope"]):
            raise RuntimeError("Invalid original application scope")
        # Scope mode inherits the real owner environment and cwd. It neither
        # creates a desktop/profile nor ties application lifetime to this worker.
        argv = ["/usr/bin/systemd-run", "--user", "--scope", "--quiet", "--collect",
                 "--unit=" + spec["scope"], "--slice=app.slice", "--expand-environment=no", "--", *spec["argv"]]
        return os.execve("/usr/bin/systemd-run", argv, environment) if environment is not None else os.execv("/usr/bin/systemd-run", argv)
    # Recheck after the gate and immediately before releasing the original app.
    # This narrows scan-to-exec races, but cannot reserve an external singleton.
    # Unreadable processes remain blockers under the same fail-closed admission.
    require_direct_launch(spec["argv"][0], registered_client(spec.get("busName")))
    if "gate" in spec:
        # Admission can take time. Revalidate the release boundary after its
        # inventory so cancellation, expiry or scope migration cannot go stale.
        if not path.exists():
            raise RuntimeError("Application launch was cancelled")
        if time.time() >= spec["expires"]:
            raise RuntimeError("Application was not released before its launch deadline")
        group = next((line[3:] for line in Path("/proc/self/cgroup").read_text().splitlines() if line.startswith("0::")), "")
        if group != expected:
            raise RuntimeError("Application helper left its exact launch scope")
    if environment is not None:
        return os.execve(spec["argv"][0], spec["argv"], environment)
    os.execv(spec["argv"][0], spec["argv"])


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--scoped":
        main(sys.argv[2], scoped=True)
    else:
        main(sys.argv[1])
