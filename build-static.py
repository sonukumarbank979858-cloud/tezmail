#!/usr/bin/env python3
# Embeds public/ into src/static.js (wrangler asset upload is not used).
import os, json
out = {}
for f in sorted(os.listdir("public")):
    out["/" + f] = open(os.path.join("public", f), encoding="utf-8").read()
out["/panel.html"] = open("admin/index.html", encoding="utf-8").read()
open("src/static.js", "w").write("export const STATIC = " + json.dumps(out) + ";\n")
print("embedded", len(out), "files")
