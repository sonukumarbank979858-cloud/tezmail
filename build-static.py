#!/usr/bin/env python3
# Embeds public/ into src/static.js (wrangler asset upload is not used). Binary files are stored as "b64:<data>".
import os, json, base64
BIN = (".png", ".ico", ".jpg", ".webp")
out = {}
for f in sorted(os.listdir("public")):
    path = os.path.join("public", f)
    if f.endswith(BIN):
        out["/" + f] = "b64:" + base64.b64encode(open(path, "rb").read()).decode()
    else:
        out["/" + f] = open(path, encoding="utf-8").read()
out["__panel__"] = open("admin/index.html", encoding="utf-8").read()
open("src/static.js", "w").write("export const STATIC = " + json.dumps(out) + ";\n")
print("embedded", len(out), "files")
