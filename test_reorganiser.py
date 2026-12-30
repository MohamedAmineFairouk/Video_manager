"""Vérifie reorganiser.py avec une fausse application en mémoire : aucun serveur, aucune vraie vidéo.
    python -m unittest test_reorganiser"""
import contextlib
import io
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import reorganiser as r


def video(id, tier, pc=False, ipad=False, cloud=None, size=1000):
    return {"id": id, "tier": tier, "pc": pc, "ipad": ipad, "cloud": cloud, "size": size, "note": 8.7, "title": f"V:{id}", "fileName": f"{id}.arv", "placed": False, "action": None}


class FakeApp:
    def __init__(self, videos):
        self.v = {x["id"]: x for x in videos}
        self.calls = []
        self.short = set()  # vidéos dont la copie arrive incomplète

    def plan(self):
        tiers = {t: {"minNote": 1.0} for t in ("pc", "ipad", "drive")}
        return {"videos": [dict(x) for x in self.v.values()], "tiers": tiers, "halfLifeDays": 60}

    def call(self, method, path, body=None):
        self.calls.append((path, body))
        for i in (body or {}).get("ids", []):
            x = self.v[i]
            if path == "/api/storage/reintegrate":
                assert x["cloud"]
                x["pc"] = True
            elif path == "/api/cloud/upload":
                if body["account"] == 0:
                    x["cloud"] = "drive"
                assert x["cloud"], "retirée du PC sans copie dans le cloud"
                x["pc"] = False
            elif path == "/api/cloud/remove":
                assert x["pc"], "retirée du cloud sans copie sur le PC"
                x["cloud"] = None
            elif path == "/api/placement/ipad":
                x["ipad"] = body["on"]
            elif path == "/api/placement/ipad-only":
                assert x["ipad"], "retirée sans être sur l'iPad"
                x["pc"], x["cloud"] = False, None

    def open(self, method, path, body=None, data=None, size=None):
        i = int(path.split("=")[1].split(".")[0])
        assert self.v[i]["pc"] or self.v[i]["cloud"] == "s3", "illisible"
        return io.BytesIO(b"x" * (self.v[i]["size"] - (1 if i in self.short else 0)))

    def wait_job(self): return []
    def wait_queue(self, ids): return []


class Reorganise(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name) / "ipad"
        self.app = FakeApp([
            video(1, "pc", pc=True), video(2, "pc", cloud="drive"), video(3, "pc", cloud="s3"),
            video(4, "ipad", pc=True), video(5, "ipad", cloud="drive"), video(6, "ipad", cloud="s3"), video(7, "ipad", pc=True, cloud="drive"),
            video(8, "drive", cloud="drive"), video(9, "drive", pc=True), video(10, "drive", pc=True, cloud="drive")])

    def run_step(self, name, answer="OUI", **opts):
        a = SimpleNamespace(dossier=str(self.dir), lot=10, oui=False, ipad_seul=False, source=None)
        a.__dict__.update(opts)
        out = io.StringIO()
        with mock.patch("builtins.input", return_value=answer), mock.patch.object(r, "free", return_value=100 * r.GB), contextlib.redirect_stdout(out):
            r.STEPS[name](self.app, a)
        return out.getvalue()

    def state(self, i):
        x = self.app.v[i]
        return x["pc"], x["ipad"], x["cloud"]

    def test_plan_ne_change_rien(self):
        self.run_step("plan")
        self.assertEqual(self.app.calls, [])

    def test_sans_oui_rien_ne_part(self):
        for step in ("pc", "ipad", "drive", "ranger"):
            with self.assertRaises(r.Stop):
                self.run_step(step, answer="oui")
        self.assertEqual(self.app.calls, [])
        self.assertFalse(self.dir.exists())

    def test_tout_le_parcours(self):
        self.run_step("pc")
        self.run_step("ipad")
        self.assertEqual(sorted(r.folder_files(self.dir)), [4, 5, 6, 7])
        self.assertEqual(self.state(5), (False, False, "drive"))  # passée par le PC, repartie
        self.assertEqual(self.state(4), (True, False, None))
        self.run_step("ranger")  # 7 n'est pas encore confirmée sur l'iPad
        self.assertTrue(self.app.v[7]["pc"])
        self.run_step("ipad-ok")
        self.assertEqual(r.folder_files(self.dir), {})
        self.run_step("drive")
        self.run_step("ranger")
        expected = {1: (True, False, None), 2: (True, False, "drive"), 3: (True, False, "s3"),
                    4: (True, True, None),  # seule copie : gardée tant qu'on ne demande pas --ipad-seul
                    5: (False, True, "drive"), 6: (False, True, "s3"), 7: (False, True, "drive"),
                    8: (False, False, "drive"), 9: (False, False, "drive"), 10: (False, False, "drive")}
        self.assertEqual({i: self.state(i) for i in expected}, expected)
        self.run_step("vider-s3")
        self.assertEqual((self.state(3), self.state(6)), ((True, False, None), (False, True, "s3")))
        self.run_step("ranger", ipad_seul=True)
        self.assertEqual((self.state(4), self.state(6), self.state(5)), ((False, True, None), (False, True, None), (False, True, "drive")))

    def test_ipad_seul_demande_toujours(self):
        self.app.v[4]["ipad"] = True
        with self.assertRaises(r.Stop):
            self.run_step("ranger", answer="", oui=True, ipad_seul=True)
        self.assertEqual(self.app.calls, [])

    def test_copie_incomplete_pas_gardee(self):
        self.app.short.add(4)
        out = self.run_step("ipad")
        self.assertIn("copie incomplète", out)
        self.assertNotIn(4, r.folder_files(self.dir))
        self.assertEqual([f for f in self.dir.iterdir() if f.suffix == ".part"], [])
        self.app.short.clear()
        self.run_step("ipad")  # reprend seulement celle qui manque
        self.assertIn(4, r.folder_files(self.dir))

    def test_lots(self):
        self.run_step("ipad", lot=2000 / r.GB)
        self.assertEqual(len(r.folder_files(self.dir)), 2)
        with self.assertRaises(r.Stop):
            self.run_step("ipad", lot=2000 / r.GB)


if __name__ == "__main__":
    unittest.main()
