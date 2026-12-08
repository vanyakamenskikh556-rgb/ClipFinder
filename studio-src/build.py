"""Bundle the studio into a single page for standalone and embedded use."""
from pathlib import Path

root = Path(__file__).resolve().parent
modules = ("motion.js", "physics.js", "autotune.js", "motion-draw.js", "draw.js", "reel.js", "export.js", "ui.js")
source = "'use strict';\n\n" + "\n".join((root / name).read_text(encoding="utf-8") for name in modules)
page = (root / "page.html").read_text(encoding="utf-8").replace("/* STUDIO_SOURCE */", source)
(root.parent / "ball_escape_studio_v4.html").write_text(page, encoding="utf-8")
