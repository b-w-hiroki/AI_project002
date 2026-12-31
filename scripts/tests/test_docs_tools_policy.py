import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from check_docs import validate, affected_areas

class TestToolsPolicy(unittest.TestCase):
    def setUp(self):
        self.policy = json.loads((ROOT / "docs/docs-policy.json").read_text(encoding="utf-8"))
        self.record = "docs/updates/2026-12-31-pr495-tools-guard.json"
        self.design = self.policy["areas"]["platform"]["design"]
        self.tool = "tools/game-release-check/index.html"
        self.note = json.loads((ROOT / self.record).read_text(encoding="utf-8"))
        self.files = {r[k] for r in self.policy["areas"].values() for k in ("spec", "design")}
        self.files.update(("docs/current/README.md", "docs/documentation-workflow.md", self.record, self.tool))
    def read(self, path):
        return json.dumps(self.note, ensure_ascii=False) if path == self.record else "# Test fixture\n"
    def test_tools_is_mapped(self):
        for path in (self.tool, "tools/future-tool/code.js"):
            self.assertIn("platform", affected_areas({path}, self.policy["areas"])[0])
    def test_missing_fresh_record_fails(self):
        errors = validate(self.policy, {self.tool}, set(), self.files, self.read)
        self.assertTrue(any("platform: add a new" in error for error in errors))
    def test_added_record_passes(self):
        self.assertEqual([], validate(self.policy, {self.tool, self.design, self.record}, {self.record}, self.files, self.read))
    def test_updated_without_design_diff_fails(self):
        errors = validate(self.policy, {self.tool, self.record}, {self.record}, self.files, self.read)
        self.assertTrue(any("declared updated but file did not change" in error for error in errors))

if __name__ == "__main__":
    unittest.main()
