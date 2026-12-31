"""Return just the tap coordinates for the test upload. Never save the shade."""
import re
import sys
import xml.etree.ElementTree as ET


def bounds(node):
    return list(map(int, re.findall(r"\d+", node.get("bounds", ""))))


def resource(node):
    return node.get("resource-id", "").split("/")[-1]


def labels(node):
    return {node.get(key, "").strip().lower() for key in ("text", "content-desc")}


def control(root):
    system = "com.android.systemui"
    titles = [n for n in root.iter() if n.get("package") == system and "uploading media" in labels(n)]
    if len(titles) != 1:
        return
    title = titles[0]
    parents = {child: node for node in root.iter() for child in node}
    row = title
    expand = None
    while row in parents:
        row = parents[row]
        nodes = list(row.iter())
        # Stop before crossing into the shade or a neighbouring notification.
        if any(resource(n) == "title" and n is not title for n in nodes):
            break
        if resource(row) in ("notification_stack_scroller", "notification_panel"):
            break
        for node in nodes:
            box = bounds(node)
            if node.get("package") != system or len(box) != 4:
                continue
            left, top, right, bottom = box
            if right <= left or bottom <= top:
                continue
            point = ((left + right) // 2, (top + bottom) // 2)
            names = labels(node)
            if "cancel" in names:
                return ("cancel", *point)
            if any(name.startswith("expand") for name in names) or resource(node) == "expand_button":
                expand = ("expand", *point)
        # The action is a sibling of the header, which can have its own
        # expand button even when the notification is already expanded.
        if resource(row) in ("expandableNotificationRow", "notification_row"):
            break
    return expand


if __name__ == "__main__":
    xml = sys.stdin.read()
    if "<hierarchy" in xml and "</hierarchy>" in xml:
        root = ET.fromstring(xml[xml.index("<hierarchy"):xml.index("</hierarchy>") + len("</hierarchy>")])
        result = control(root)
        if result:
            print(*result)
