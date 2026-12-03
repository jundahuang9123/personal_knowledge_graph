"""Verify first launch, the sample graph and persistence on an attached test device."""
import re
import subprocess
import time
import xml.etree.ElementTree as ET

PACKAGE = "io.github.jundahuang9123.personalgraph"


def adb(*args):
    return subprocess.check_output(["adb", *args], text=True, timeout=30)


def find_node(label):
    end = time.monotonic() + 55
    labels = []
    while time.monotonic() < end:
        try:
            adb("shell", "uiautomator", "dump", "/sdcard/pg-test.xml")
            doc = ET.fromstring(adb("exec-out", "cat", "/sdcard/pg-test.xml"))
            labels = []
            for node in doc.iter("node"):
                name = node.get("text") or node.get("content-desc", "")
                if name:
                    labels.append(name)
                if label.casefold() in name.casefold():
                    return node
        except (ET.ParseError, subprocess.SubprocessError):
            pass
        time.sleep(1)
    raise SystemExit(f"Could not find {label!r}. Visible labels: {labels[:40]}")


def launch():
    adb("shell", "am", "start", "-W", "-n", PACKAGE + "/.GraphActivity")


launch()
button = find_node("Try the sample graph")
x1, y1, x2, y2 = map(int, re.findall(r"\d+", button.get("bounds")))
adb("shell", "input", "tap", str((x1+x2)//2), str((y1+y2)//2))
find_node("Robin Marin")
find_node("17 links")
adb("shell", "am", "force-stop", PACKAGE)
launch()
find_node("Robin Marin")
find_node("17 links")
print("Verified Android launch, sample import and persistence after restarting.")
