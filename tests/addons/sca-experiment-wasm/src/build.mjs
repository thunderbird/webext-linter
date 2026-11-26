// Copies the add-on into dist/.
import fs from "node:fs";
fs.rmSync("dist", { recursive: true, force: true });
fs.cpSync(".", "dist", {
  recursive: true,
  filter: (src) => !/^(dist|node_modules|build\.mjs|package(-lock)?\.json)$/.test(src),
});
