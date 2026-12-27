import { cpSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
mkdirSync(join(root, "dist", "renderer"), { recursive: true });
mkdirSync(join(root, "dist", "resources"), { recursive: true });
cpSync(join(root, "src", "renderer"), join(root, "dist", "renderer"), { recursive: true });
cpSync(join(root, "resources"), join(root, "dist", "resources"), { recursive: true });
mkdirSync(join(root, "dist", "resources", "plugin-template"), { recursive: true });
cpSync(join(root, "plugins", "example-hello"), join(root, "dist", "resources", "plugin-template"), { recursive: true });
mkdirSync(join(root, "dist", "resources", "bundled-plugins"), { recursive: true });
