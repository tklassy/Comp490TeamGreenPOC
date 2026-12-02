"""Exercise the Windows stop command on loopback ports allocated to this test."""

import os
import queue
import re
import socket
import subprocess
import sys
import threading
import unittest
from pathlib import Path


SERVER = Path(__file__).resolve().parents[1] / "server.py"


@unittest.skipUnless(os.name == "nt", "Windows stop protocol")
class StopCommandTests(unittest.TestCase):
    def check_stop(self, port, expected_code):
        self.assertNotEqual(port, 8000)
        result = subprocess.run(
            [sys.executable, "-B", str(SERVER), "--stop", "--port", str(port)],
            capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(result.returncode, expected_code, result.stdout + result.stderr)

    def test_stops_own_server_and_succeeds_again_after_exit(self):
        process = subprocess.Popen(
            [sys.executable, "-B", "-u", str(SERVER), "--port", "0"],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        try:
            # Read the assigned port with a deadline even if startup fails or hangs.
            ready = queue.Queue()
            reader = threading.Thread(target=lambda: ready.put(process.stdout.readline()), daemon=True)
            reader.start()
            line = ready.get(timeout=10)
            match = re.search(r"http://127\.0\.0\.1:(\d+)", line)
            self.assertIsNotNone(match, line)
            port = int(match.group(1))
            self.check_stop(port, 0)
            self.assertEqual(process.wait(timeout=5), 0)
            self.check_stop(port, 0)
        finally:
            if process.poll() is None:
                process.kill()
                process.wait(timeout=5)
            process.stdout.close()

    def test_unrelated_listener_keeps_its_port(self):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            listener.settimeout(3)
            self.check_stop(listener.getsockname()[1], 2)
            with socket.create_connection(listener.getsockname(), timeout=3) as client:
                peer, _ = listener.accept()
                with peer:
                    peer.sendall(b"ok")
                    self.assertEqual(client.recv(2), b"ok")
