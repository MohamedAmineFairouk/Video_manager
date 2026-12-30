#!/usr/bin/env python3
"""Envoie les vidéos de D:/ipad sur l'iPad par le Wi-Fi.

    python envoyer_ipad.py                             iPad à l'adresse donnée dans Ar44 (Réglages)
    python envoyer_ipad.py --ipad 192.168.1.20:8989    à une autre adresse

Avant : ouvre l'application de partage sur l'iPad, branche-le et garde l'écran allumé.
Chaque vidéo est vérifiée une fois arrivée (taille, début, milieu et fin), puis notée « sur l'iPad » dans Ar44.
On peut l'arrêter (Ctrl+C) et le relancer : il n'envoie que ce qui manque.
À la fin, il propose de vider D:/ipad. Il ne supprime rien sur l'iPad, dans Ar44 ni dans les clouds.
"""
import argparse
import ctypes
import http.client
import sys
import time
import unicodedata
import urllib.parse
import xml.etree.ElementTree as ET
from pathlib import Path

import reorganiser as r

BLOCK = 256 * 1024
SAMPLE = 64 * 1024
OFF = "L'iPad ne répond pas à {} : ouvre l'application de partage et garde l'écran allumé, puis relance la même commande."


class Ipad:
    def __init__(self, address):
        self.address = address.strip().removeprefix("http://").rstrip("/")

    def request(self, method, path, headers=None, timeout=20):
        c = http.client.HTTPConnection(self.address, timeout=timeout)
        try:
            c.request(method, urllib.parse.quote(path), headers=headers or {})
            a = c.getresponse()
            return a.status, a.read()
        finally:
            c.close()

    def files(self):
        """{ id : (chemin, taille) } des vidéos déjà sur l'iPad."""
        try:
            status, body = self.request("PROPFIND", "/", {"Depth": "1"})
        except (OSError, http.client.HTTPException):
            raise r.Stop("\n" + OFF.format(self.address))
        if status != 207:
            raise r.Stop(f"\nL'iPad a refusé la liste de ses fichiers (réponse {status}).")
        found = {}
        for e in ET.fromstring(body).iter("{DAV:}response"):
            path = urllib.parse.unquote(urllib.parse.urlparse(e.findtext("{DAV:}href", "")).path)
            size = e.findtext(".//{DAV:}getcontentlength")
            m = r.ID.search(path)
            if m and size:
                found[int(m.group(1))] = (path, int(size))
        return found

    def send(self, file, path, sent):
        """Envoie le fichier ; sent(n) est appelée après chaque morceau de n octets."""
        c = http.client.HTTPConnection(self.address, timeout=60)
        try:
            c.putrequest("PUT", urllib.parse.quote(path))
            c.putheader("Content-Length", str(file.stat().st_size))
            c.putheader("Content-Type", "video/mp4")
            c.endheaders()
            with open(file, "rb") as f:
                while data := f.read(BLOCK):
                    c.send(data)
                    sent(len(data))
            status = c.getresponse().status
            if status not in (200, 201, 204):
                raise OSError("plus de place sur l'iPad" if status == 507 else f"refusée par l'iPad (réponse {status})")
        finally:
            c.close()

    def same(self, file, path):
        """Même contenu au début, au milieu et à la fin."""
        size = file.stat().st_size
        with open(file, "rb") as f:
            for at in {0, size // 2, max(0, size - SAMPLE)}:
                f.seek(at)
                data = f.read(SAMPLE)
                status, got = self.request("GET", path, {"Range": f"bytes={at}-{at + len(data) - 1}"})
                if status != 206 or got != data:
                    return False
        return True


def plain(name):
    """L'application de l'iPad refuse les lettres accentuées dans les noms : é devient e."""
    return "".join(c for c in unicodedata.normalize("NFD", name) if not unicodedata.combining(c))


def minutes(seconds):
    m = max(1, round(seconds / 60))
    return f"{m // 60} h {m % 60:02d}" if m >= 60 else f"{m} min"


def check(ipad, file, id):
    """La vidéo est entière sur l'iPad."""
    there = ipad.files().get(id)
    return bool(there) and there[1] == file.stat().st_size and ipad.same(file, there[0])


def send_all(app, ipad, todo):
    """todo : [(vidéo, fichier)]. Renvoie les erreurs."""
    everything, done, start, shown, errors, row = sum(f.stat().st_size for _, f in todo), 0, time.time(), 0, [], 0
    for n, (v, file) in enumerate(todo, 1):
        size, before = file.stat().st_size, done

        def sent(k):
            nonlocal done, shown
            done += k
            if time.time() - shown < 0.5:
                return
            shown = time.time()
            speed = done / max(0.1, time.time() - start)
            r.progress(f"{n}/{len(todo)}  {r.go(done)} / {r.go(everything)}  {speed / 1e6:.1f} Mo/s  reste {minutes((everything - done) / speed)}")

        try:
            # Un envoi coupé a pu laisser un morceau, peut-être sous un autre nom : on le remplace.
            there = ipad.files().get(v["id"])
            ipad.send(file, there[0] if there else "/" + plain(file.name), sent)
            if not check(ipad, file, v["id"]):
                raise OSError("arrivée abîmée ou incomplète")
            app.call("POST", "/api/placement/ipad", {"ids": [v["id"]], "on": True})
            row = 0
        except (OSError, http.client.HTTPException) as e:
            done = before + size
            errors.append(f"{v['title']} : {e or type(e).__name__}")
            row += 1
            ipad.files()  # arrête tout si l'iPad ne répond plus
            if row == 3:
                r.report(errors)
                raise r.Stop("\nTrois échecs de suite : vérifie la place libre sur l'iPad, puis relance la même commande.")
    print()
    return errors


def empty(app, ipad, files, videos):
    """Propose de supprimer du PC les fichiers préparés qui sont entiers sur l'iPad."""
    there = ipad.files()
    marked = {v["id"] for v in app.plan()["videos"] if v["ipad"]}
    ready = {i: f for i, f in files.items() if i in marked and i in there and there[i][1] == f.stat().st_size}
    if not ready:
        return
    try:
        r.confirm(r.line("Vider le dossier du PC", [videos[i] for i in ready]) + "\nRegarde d'abord une ou deux vidéos sur l'iPad."
                  "\nSeules ces copies préparées sont supprimées : rien ne change dans Ar44.", False)
    except r.Stop:
        return print("Dossier gardé. Relance la même commande quand tu voudras le vider.")
    for f in ready.values():
        f.unlink()
    print("✔ Dossier vidé.")


def main(argv=None, app=None):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf8")
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--ipad", help="adresse du partage (défaut : celle des Réglages d'Ar44)")
    p.add_argument("--dossier", default="D:/ipad")
    p.add_argument("--app", default="http://arcad44-local.com:7478")
    a = p.parse_args(argv)
    app = app or r.App(a.app)
    if sys.platform == "win32":
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)  # pas de veille du PC pendant l'envoi
    try:
        address = a.ipad or app.call("GET", "/api/ipad")["url"]
        if not address:
            raise r.Stop("Donne d'abord l'adresse de l'iPad dans Ar44 (Réglages > iPad).")
        ipad = Ipad(address)
        there = ipad.files()
        videos = {v["id"]: v for v in app.plan()["videos"]}
        files = {i: f for i, f in r.folder_files(Path(a.dossier)).items() if i in videos and f.stat().st_size == videos[i]["size"]}
        todo, arrived = [], []
        for i, f in files.items():
            if i in there and there[i][1] == f.stat().st_size and (videos[i]["ipad"] or ipad.same(f, there[i][0])):
                arrived.append(videos[i])
            else:
                todo.append((videos[i], f))
        todo.sort(key=lambda x: -x[0]["note"])
        print(r.line("Déjà sur l'iPad", arrived))
        print(r.line("À envoyer", [v for v, _ in todo]))
        unmarked = [v["id"] for v in arrived if not v["ipad"]]
        if unmarked:
            app.call("POST", "/api/placement/ipad", {"ids": unmarked, "on": True})
        errors = []
        if todo:
            r.confirm(f"Il faut {r.go(sum(f.stat().st_size for _, f in todo))} libres sur l'iPad. Laisse Ar44 et le partage de l'iPad ouverts, écran allumé."
                      "\nLes vidéos seront lisibles sur l'iPad (non brouillées).", False)
            errors = send_all(app, ipad, todo)
            r.report(errors)
        if not files:
            return print(f"Aucune vidéo prête dans {a.dossier}.")
        if not errors:
            print("✔ Toutes les vidéos prêtes sont sur l'iPad.")
        empty(app, ipad, files, videos)
    except r.Stop as e:
        print(e)
        return 1
    except (OSError, http.client.HTTPException) as e:
        print(f"\nConnexion coupée ({e or type(e).__name__}). Relance la même commande pour continuer.")
        return 1
    except KeyboardInterrupt:
        print("\nArrêté. Relance la même commande pour continuer.")
        return 130
    return 0


if __name__ == "__main__":
    sys.exit(main())
