# Flashes Basic to the board and checks it against the test server, once over ws:// on the LAN and once over
# wss:// through a cloudflared quick tunnel. Run from anywhere:
# `SUPERLINE_BOARD_PORT=<port from pio device list> python3 arduino/scripts/device_check.py [ws|wss]`.

import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

try:
    import serial  # noqa: F401
except ImportError:
    # pyserial ships with PlatformIO: run again under the interpreter `pio` uses.
    with open(os.path.realpath(shutil.which("pio"))) as launcher:
        python = launcher.readline().strip().removeprefix("#!")
    os.execv(python, [python, *sys.argv])

from serial_read import open_and_reset

ARDUINO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = os.environ.get("SUPERLINE_BOARD_PORT")
BANNER = "SuperLine "
children = []
outputs = {}


def fail(reason, log=""):
    if log:
        print("--- serial ---\n" + log[-3000:])
    print(f"FAIL: {reason}")
    sys.exit(1)


def spawn(args, **kwargs):
    out = tempfile.TemporaryFile()
    child = subprocess.Popen(args, stdout=out, stderr=subprocess.STDOUT, start_new_session=True, **kwargs)
    children.append(child)
    outputs[child.pid] = out
    return child


def wait_for(child, pattern, seconds, what):
    seen = ""
    end = time.time() + seconds
    while time.time() < end:
        outputs[child.pid].seek(0)
        seen = outputs[child.pid].read().decode("utf-8", "replace")
        match = re.search(pattern, seen)
        if match:
            return match
        if child.poll() is not None:
            fail(f"{what} exited with code {child.returncode}:\n{seen[-2000:]}")
        time.sleep(0.1)
    fail(f"{what} was not ready within {seconds} s:\n{seen[-2000:]}")


def lan_address():
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    probe.connect(("192.0.2.1", 9))  # sends nothing; only picks the outgoing interface
    address = probe.getsockname()[0]
    probe.close()
    return address


def start_tunnel(port):
    tunnel = spawn(["cloudflared", "tunnel", "--no-autoupdate", "--url", f"http://127.0.0.1:{port}"])
    host = wait_for(tunnel, r"https://([a-z0-9-]+\.trycloudflare\.com)", 60, "cloudflared").group(1)
    end = time.time() + 90
    while time.time() < end:
        try:
            request = urllib.request.Request(f"https://{host}/health", headers={"user-agent": "curl/8"})
            if urllib.request.urlopen(request, timeout=5).read() == b"ok":
                return host
        except OSError:
            time.sleep(2)
    fail(f"the tunnel {host} did not serve /health within 90 s")


def check(name, host, port, flags):
    print(f"== {name}: {host}:{port}")
    env = {**os.environ, "SUPERLINE_HOST": host, "SUPERLINE_PORT": str(port), "PLATFORMIO_BUILD_FLAGS": flags}
    build = subprocess.run(["pio", "run", "-e", "esp32", "-t", "upload", "--upload-port", PORT], cwd=ARDUINO, env=env, capture_output=True, text=True)
    if build.returncode:
        fail(f"{name}: build or upload failed:\n{(build.stdout + build.stderr)[-3000:]}")
    size = re.search(r"Flash: .*", build.stdout)
    link = open_and_reset(PORT)
    log = ""
    # Each phase is searched for after the previous one, so the last one proves the reconnect; inside a phase
    # the order is free. The server closes the connection 20 ms after the drop request, before a tick can arrive.
    answer = ("a request answer", 'time: {"now":')
    event = ("the event", 'notice: {"text":"hello from the board"}')
    phases = [
        [("the first open", "state: open")],
        [answer, event],
        [("the reconnect", "state: connecting")],
        [("the second open", "state: open")],
        [answer, event, ("a topic delivery", 'tick: {"n":')],
    ]
    at = 0
    end = time.time() + 90
    while phases:
        missing = [what for what, text in phases[0] if text not in log[at:]]
        if not missing:
            at = max(log.index(text, at) + len(text) for _, text in phases.pop(0))
            continue
        if time.time() > end:
            fail(f"{name}: no {missing[0]} within 90 s (phase {6 - len(phases)} of 5)", log)
        log += link.read(4096).decode("utf-8", "replace")
        if log.count(BANNER) > 1:
            fail(f"{name}: the board restarted", log)
    link.close()
    for line in re.findall(r"heap .*", log):
        print("  " + line.strip())
    if size:
        print("  " + size.group(0).strip())
    print(f"  PASS {name}")


def main():
    if not PORT:
        fail("set SUPERLINE_BOARD_PORT to the board's serial port (see `pio device list`)")
    runs = sys.argv[1:] or ["ws", "wss"]
    server_dir = os.path.join(ARDUINO, "test-server")
    server = spawn([os.path.join(server_dir, "node_modules/.bin/tsx"), "server.ts"], cwd=server_dir)
    port = int(wait_for(server, r"READY (\d+)", 30, "the test server").group(1))
    if "ws" in runs:
        check("ws", lan_address(), port, "-DSUPERLINE_DROP_ONCE")
    if "wss" in runs:
        check("wss", start_tunnel(port), 443, "-DSUPERLINE_DROP_ONCE -DSUPERLINE_SECURE")
    print("PASS")


if __name__ == "__main__":
    try:
        main()
    finally:
        for child in children:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGTERM)  # tsx runs the server in a child of its own
