import sys
import time

import serial


def open_and_reset(port):
    link = serial.Serial()
    link.port = port
    link.baudrate = 115200
    link.timeout = 0.2
    link.dtr = False
    link.rts = False
    link.open()
    link.rts = True
    time.sleep(0.1)
    link.rts = False
    return link


if __name__ == "__main__":
    link = open_and_reset(sys.argv[1])
    end = time.time() + (float(sys.argv[2]) if len(sys.argv) > 2 else 5)
    while time.time() < end:
        data = link.read(4096)
        if data:
            sys.stdout.write(data.decode("utf-8", "replace"))
            sys.stdout.flush()
