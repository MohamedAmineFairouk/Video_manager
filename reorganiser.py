#!/usr/bin/env python3
"""Range les vidéos d'Ar44 d'après leur note : les meilleures sur le PC, les suivantes sur l'iPad, le reste dans Drive.

Le plan vient de l'application (page Rangement) ; ce script l'applique en passant par elle, étape par étape.
Il ne touche jamais lui-même à la base ni au dossier des vidéos.

    python reorganiser.py                 montre le plan, ne change rien
    python reorganiser.py pc              1. ramène sur le PC celles qui doivent y être (depuis Drive et S3)
    python reorganiser.py ipad            2. prépare un dossier de vidéos à copier sur l'iPad
    python reorganiser.py ipad-ok         3. après la copie : les note « sur l'iPad » et vide le dossier
                                             (refaire 2 et 3 jusqu'à la dernière)
    python reorganiser.py drive           4. envoie dans Drive celles du reste qui ne sont dans aucun cloud
    python reorganiser.py ranger          5. retire du PC ce qui n'a rien à y faire et qui est déjà dans un cloud

En plus, seulement si tu le demandes :
    python reorganiser.py ranger --ipad-seul    vidéos de l'iPad sans copie dans Drive : l'iPad garde la SEULE copie
    python reorganiser.py vider-s3              retire du S3 les vidéos qui sont aussi sur le PC
    python reorganiser.py retour DOSSIER        remet sur le PC des vidéos rapportées de l'iPad

Plus tard, quand des notes ont changé, relancer les mêmes étapes suffit : seules les vidéos à changer de place bougent
(la liste est dans la page Rangement, « À rafraîchir »).

Chaque étape montre ce qu'elle va faire et attend « OUI ». On peut l'arrêter et la relancer : elle reprend ce qui manque.
"""
import argparse
import json
import re
import shutil
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

GB = 1_000_000_000
MARGIN = 5 * GB  # place toujours laissée libre sur le disque
ID = re.compile(r"\[(\d+)\]\.mp4$")


class Stop(Exception):
    """Arrêt expliqué à l'utilisateur."""


class App:
    def __init__(self, url):
        self.url = url.rstrip("/")

    def open(self, method, path, body=None, data=None, size=None):
        headers = {}
        if body is not None:
            data, headers["Content-Type"] = json.dumps(body).encode(), "application/json"
        if size is not None:
            headers.update({"Content-Length": str(size), "Content-Type": "application/octet-stream"})
        req = urllib.request.Request(self.url + path, data=data, headers=headers, method=method)
        try:
            return urllib.request.urlopen(req, timeout=300)
        except urllib.error.HTTPError as e:
            if e.code == 404 and path == "/api/placement":
                raise Stop("Cette version d'Ar44 ne connaît pas le rangement par note : installe d'abord la nouvelle.")
            raise Stop(e.read().decode("utf8", "replace")[:500] or f"Erreur {e.code} sur {path}")
        except urllib.error.URLError as e:
            raise Stop(f"Ar44 ne répond pas à {self.url} ({e.reason}). Est-elle lancée ?")

    def call(self, method, path, body=None):
        with self.open(method, path, body) as r:
            raw = r.read()
        return json.loads(raw) if raw else None

    def plan(self):
        return self.call("GET", "/api/placement")

    def wait_job(self):
        """Attend la fin de la tâche de stockage en cours. Renvoie ses erreurs."""
        while True:
            job = self.call("GET", "/api/storage/job")
            if not job or job["finished"]:
                print()
                return job["errors"] if job else []
            progress(f"{job['done']}/{job['total']}  {job['bytesDone'] / GB:.1f}/{job['bytesTotal'] / GB:.1f} Go")
            time.sleep(1)

    def wait_queue(self, ids):
        """Attend que la file d'envoi ait traité ces vidéos. Renvoie ses erreurs."""
        ids = set(ids)
        while True:
            q = self.call("GET", "/api/cloud/queue")
            mine = [i for i in q["items"] if i["id"] in ids]
            errors = [f"{i['title']} : {i.get('error')}" for i in mine if i["status"] == "error"]
            left = len(mine) - len(errors)
            if not left:
                print()
                return errors
            if q["state"] in ("blocked", "paused", "stopping"):
                raise Stop(f"\nLes envois sont arrêtés ({q.get('reason') or 'en pause'}). Relance-les depuis la page Rangement, puis relance cette étape.")
            progress(f"encore {left} vidéo(s)")
            time.sleep(2)


def progress(text):
    print("\r  " + text.ljust(60), end="", flush=True)


def go(size):
    return f"{size / GB:.1f} Go".replace(".", ",")


def total(videos):
    return sum(v["size"] for v in videos)


def line(label, videos):
    return f"{label:<48}{len(videos):>5} vidéos  {go(total(videos)):>8}"


def confirm(text, yes_all):
    print("\n" + text)
    if not yes_all and input("Tape OUI pour continuer : ").strip() != "OUI":
        raise Stop("Rien n'a été fait.")


def report(errors):
    if errors:
        print(f"\n⚠ {len(errors)} échec(s), à reprendre en relançant la même étape :")
        print("\n".join("  - " + e for e in errors))


def free(folder):
    while not folder.exists():
        folder = folder.parent
    return shutil.disk_usage(folder).free


def file_name(v):
    title = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", v["title"] or "sans titre").strip(". ")[:120]
    return f"{v['note']:04.1f} {title} [{v['id']}].mp4"  # 08.7 : triées par note sur l'iPad


def folder_files(folder):
    """{ id : fichier terminé } du dossier préparé pour l'iPad."""
    if not folder.is_dir():
        return {}
    return {int(m.group(1)): f for f in folder.iterdir() if (m := ID.search(f.name))}


# ---------------------------------------------------------------- étapes

def step_plan(app, a):
    p = app.plan()
    v = p["videos"]
    tier = {t: [x for x in v if x["tier"] == t] for t in ("pc", "ipad", "drive")}
    alone = [x for x in tier["ipad"] if x["cloud"] != "drive"]
    print(f"\n{len(v)} vidéos, {go(total(v))}. Note sur 10 = étoiles (1 à 5) + vues (0 à 5) ; une vue compte moitié moins tous les {p['halfLifeDays']} jours.\n")
    for t, name in (("pc", "PC"), ("ipad", "iPad"), ("drive", "Drive")):
        low = p["tiers"][t]["minNote"]
        print(line(name, tier[t]) + (f"   note {low} et plus" if low is not None else ""))
    print("\nÀ faire :")
    print(line("1. ramener sur le PC", [x for x in tier["pc"] if not x["pc"]]))
    print(line("2-3. copier sur l'iPad", [x for x in tier["ipad"] if not x["ipad"]]))
    print(line("4. envoyer dans Drive", [x for x in tier["drive"] if not x["cloud"]]))
    print(line("5. retirer du PC (copie dans un cloud)", removable(v)))
    print(line("à supprimer de l'iPad (page Rangement)", [x for x in v if x["action"] == "unpad"]))
    print(line("à rapporter de l'iPad (étape retour)", [x for x in v if x["action"] == "bring"]))
    print("\nÀ savoir :")
    print(line("Sur l'iPad, sans copie dans Drive", alone))
    print(line("Sur le PC, sans copie dans un cloud", [x for x in tier["pc"] if not x["cloud"]]))
    print("\nRien n'a été changé.")


def bring_to_pc(app, videos):
    if not videos:
        return []
    app.call("POST", "/api/storage/reintegrate", {"ids": [v["id"] for v in videos]})
    return app.wait_job()


def step_pc(app, a):
    todo = [v for v in app.plan()["videos"] if v["tier"] == "pc" and not v["pc"] and v["cloud"]]
    if not todo:
        return print("Les vidéos du PC y sont déjà toutes.")
    confirm(line("Ramener sur le PC", todo) + "\nLeur copie dans le cloud est gardée.", a.oui)
    report(bring_to_pc(app, todo))


def leave_pc(app, videos):
    """Retire du PC des vidéos dont la copie est déjà dans un cloud. L'application vérifie la copie avant."""
    if not videos:
        return []
    ids = [v["id"] for v in videos]
    app.call("POST", "/api/cloud/upload", {"ids": ids, "keepLocal": False, "account": None})
    app.call("POST", "/api/cloud/queue/now", {"ids": ids})
    return app.wait_queue(ids)


def copy_file(app, v, folder):
    target = folder / file_name(v)
    part = target.with_suffix(".part")
    query = urllib.parse.urlencode({"fileName": v["fileName"]})
    try:
        with app.open("GET", "/api/videos/file?" + query) as r, open(part, "wb") as out:
            shutil.copyfileobj(r, out, 1024 * 1024)
        if part.stat().st_size != v["size"]:
            raise Stop("copie incomplète")
        part.replace(target)
    finally:
        part.unlink(missing_ok=True)


def step_ipad(app, a):
    folder = Path(a.dossier)
    ready = folder_files(folder)
    waiting = [v for v in app.plan()["videos"] if v["tier"] == "ipad" and not v["ipad"]]
    todo = [v for v in waiting if v["id"] not in ready and (v["pc"] or v["cloud"])]
    if not todo:
        return print("Rien de plus à préparer." + (f" {len(ready)} vidéo(s) attendent dans {folder} : copie-les, puis lance ipad-ok." if ready else ""))
    # Une vidéo de Drive passe par le PC avant d'arriver dans le dossier : elle compte deux fois un moment.
    room = min(a.lot * GB, free(folder) - MARGIN)
    batch, used = [], total([v for v in waiting if v["id"] in ready])
    for v in todo:
        if used + v["size"] * 2 > free(folder) - MARGIN or used + v["size"] > room:
            break
        batch.append(v)
        used += v["size"]
    if not batch:
        raise Stop(f"Le lot est plein, ou il ne reste pas assez de place. Copie d'abord {folder} sur l'iPad, puis lance ipad-ok.")
    confirm(line("Préparer pour l'iPad", batch) + f"\nDossier : {folder}\nLes fichiers y seront lisibles par tout le monde (non brouillés).", a.oui)
    folder.mkdir(parents=True, exist_ok=True)
    errors, fetched = [], []
    for n, v in enumerate(batch, 1):
        progress(f"{n}/{len(batch)}  {v['title']}")
        try:
            if not v["pc"] and v["cloud"] == "drive":
                failed = bring_to_pc(app, [v])
                if failed:
                    errors += failed
                    continue
                fetched.append(v)
            copy_file(app, v, folder)
        except (Stop, OSError) as e:
            errors.append(f"{v['title']} : {e}")
        if fetched and (len(fetched) >= 10 or n == len(batch)):
            errors += leave_pc(app, fetched)
            fetched = []
    if fetched:
        errors += leave_pc(app, fetched)
    report(errors)
    print(f"\n{len(folder_files(folder))} vidéo(s) prêtes dans {folder}\n"
          "Branche l'iPad, ouvre l'application « Appareils Apple » > Fichiers > VLC, et glisse les fichiers dedans.\n"
          "Vérifie qu'elles se lisent sur l'iPad, puis lance : python reorganiser.py ipad-ok")


def step_ipad_ok(app, a):
    folder = Path(a.dossier)
    sizes = {v["id"]: v for v in app.plan()["videos"]}
    done = {i: f for i, f in folder_files(folder).items() if i in sizes and f.stat().st_size == sizes[i]["size"]}
    if not done:
        return print(f"Aucune vidéo préparée dans {folder}.")
    videos = [sizes[i] for i in done]
    confirm(line("Noter « sur l'iPad »", videos) + f"\nLes fichiers de {folder} seront supprimés.\n"
            "Seulement si tu les as TOUTES copiées sur l'iPad et que tu as vérifié qu'elles se lisent.", a.oui)
    app.call("POST", "/api/placement/ipad", {"ids": list(done), "on": True})
    for f in done.values():
        f.unlink()
    left = [v for v in app.plan()["videos"] if v["tier"] == "ipad" and not v["ipad"]]
    print(line("Reste à copier sur l'iPad", left) if left else "Toutes les vidéos de l'iPad y sont.")


def step_drive(app, a):
    todo = [v for v in app.plan()["videos"] if v["tier"] == "drive" and v["pc"] and not v["cloud"]]
    if not todo:
        return print("Le reste est déjà dans un cloud.")
    confirm(line("Envoyer dans Drive, puis retirer du PC", todo), a.oui)
    ids = [v["id"] for v in todo]
    app.call("POST", "/api/cloud/upload", {"ids": ids, "keepLocal": False, "account": 0})
    app.call("POST", "/api/cloud/queue/now", {"ids": ids})
    report(app.wait_queue(ids))


def removable(videos):
    """Encore sur le PC sans devoir y être, avec une copie dans un cloud ; celles de l'iPad seulement une fois copiées dessus."""
    return [v for v in videos if v["pc"] and v["cloud"] and (v["tier"] == "drive" or v["tier"] == "ipad" and v["ipad"])]


def step_ranger(app, a):
    videos = app.plan()["videos"]
    if a.ipad_seul:
        todo = [v for v in videos if v["tier"] == "ipad" and v["ipad"] and v["cloud"] != "drive" and (v["pc"] or v["cloud"])]
        if not todo:
            return print("Aucune vidéo à garder seulement sur l'iPad.")
        confirm("⚠ " + line("L'iPad gardera la SEULE copie", todo) + "\nLe fichier du PC va dans a_supprimer, celui du S3 est retiré."
                "\nSi l'iPad est perdu, cassé ou si VLC est désinstallé, ces vidéos sont perdues.", False)
        app.call("POST", "/api/placement/ipad-only", {"ids": [v["id"] for v in todo]})
        return report(app.wait_job())
    todo = removable(videos)
    if not todo:
        return print("Rien à retirer du PC.")
    confirm(line("Retirer du PC (elles restent dans le cloud)", todo), a.oui)
    report(leave_pc(app, todo))


def step_vider_s3(app, a):
    s3 = [v for v in app.plan()["videos"] if v["cloud"] == "s3"]
    todo = [v for v in s3 if v["pc"]]
    print(line("Dans le S3", s3))
    if not todo:
        return print("Aucune n'est aussi sur le PC : rien à retirer.")
    confirm(line("Retirer du S3 (vérifiées et gardées sur le PC)", todo) + "\nLe PC gardera la seule copie de celles qui ne sont pas sur l'iPad.", a.oui)
    app.call("POST", "/api/cloud/remove", {"ids": [v["id"] for v in todo]})
    report(app.wait_job())


def step_retour(app, a):
    if not a.source:
        raise Stop("Indique le dossier : python reorganiser.py retour DOSSIER")
    known = {v["id"]: v for v in app.plan()["videos"]}
    files = {i: f for i, f in folder_files(Path(a.source)).items() if i in known and known[i]["ipad"] and not known[i]["pc"] and not known[i]["cloud"]}
    if not files:
        return print("Aucun fichier de ce dossier ne correspond à une vidéo gardée seulement sur l'iPad.")
    confirm(line("Remettre sur le PC", [known[i] for i in files]), a.oui)
    errors = []
    for i, f in files.items():
        progress(known[i]["title"])
        try:
            with open(f, "rb") as data:
                app.open("PUT", f"/api/placement/{i}/file", data=data, size=f.stat().st_size).close()
        except (Stop, OSError) as e:
            errors.append(f"{known[i]['title']} : {e}")
    print()
    report(errors)


STEPS = {"plan": step_plan, "pc": step_pc, "ipad": step_ipad, "ipad-ok": step_ipad_ok, "drive": step_drive,
         "ranger": step_ranger, "vider-s3": step_vider_s3, "retour": step_retour}


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("etape", nargs="?", default="plan", choices=STEPS)
    p.add_argument("source", nargs="?", help="dossier des vidéos rapportées de l'iPad (étape retour)")
    p.add_argument("--app", default="http://arcad44-local.com:7478", help="adresse d'Ar44 (défaut : %(default)s)")
    p.add_argument("--dossier", default="D:/ipad", help="dossier préparé pour l'iPad (défaut : %(default)s)")
    p.add_argument("--lot", type=float, default=10, help="taille d'un lot pour l'iPad, en Go (défaut : %(default)s)")
    p.add_argument("--oui", action="store_true", help="ne pas demander de confirmation (sauf --ipad-seul)")
    p.add_argument("--ipad-seul", action="store_true", help="avec ranger : ne garder que la copie de l'iPad")
    a = p.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf8")
    try:
        STEPS[a.etape](App(a.app), a)
    except Stop as e:
        print(e)
        return 1
    except KeyboardInterrupt:
        print("\nInterrompu. Relance la même étape pour continuer.")
        return 130
    return 0


if __name__ == "__main__":
    sys.exit(main())
