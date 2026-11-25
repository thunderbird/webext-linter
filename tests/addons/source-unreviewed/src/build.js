import fs from "node:fs";
fs.mkdirSync("dist", { recursive: true });
for (const f of ["manifest.json", "icon.png"]) fs.copyFileSync(f, `dist/${f}`);
fs.writeFileSync("dist/background.js", "// Built by build.js from the source.\n" + fs.readFileSync("background.js", "utf8"));
