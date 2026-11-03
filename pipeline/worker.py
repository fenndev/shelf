#!/usr/bin/env python3
"""Background job runner for add / refresh / remove library.

  add      crawl the library's public OverDrive catalog (reusing crawl.py), then merge it incrementally into books.db
  refresh  re-crawl from scratch and replace that library's availability rows (other libraries are untouched)
  remove   drop a library's availability rows (works only held by it are deleted)

Jobs live in the `job` table; the web UI polls them. One worker at a time (file lock). Safe to run from CLI or spawned by the server.
"""
import fcntl, os, shutil, sys, time, traceback, datetime, json
from common import *
import crawl
from merge import connect, Merger, EnrichStore
from libraries import LIBRARIES

LOCK = os.path.join(DATA, "worker.lock")
now = lambda: datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Progress:
    def __init__(self, conn, jid): self.conn, self.jid, self.t = conn, jid, 0
    def __call__(self, phase, done, total, msg=None, force=False):
        if not force and time.time() - self.t < 1.0: return
        self.t = time.time()
        self.conn.execute("UPDATE job SET phase=?, done=?, total=?, message=COALESCE(?,message) WHERE id=?",
                          (phase, int(done or 0), int(total or 0), msg, self.jid)); self.conn.commit()


def archive(slug):
    """Move aside previous crawl artefacts so a refresh starts clean (restorable on failure)."""
    moved = []
    for p in (os.path.join(RAW, slug + ".jsonl"), os.path.join(PROJ, "data", "state", slug + ".json"),
              os.path.join(PROJ, "data", "leaves", slug)):
        if os.path.exists(p): shutil.move(p, p + ".bak"); moved.append(p)
    return moved


def restore(moved):
    for p in moved:
        if os.path.exists(p): shutil.rmtree(p, ignore_errors=True) if os.path.isdir(p) else os.remove(p)
        if os.path.exists(p + ".bak"): shutil.move(p + ".bak", p)


def discard(moved):
    for p in moved:
        b = p + ".bak"
        if os.path.isdir(b): shutil.rmtree(b, ignore_errors=True)
        elif os.path.exists(b): os.remove(b)


def post_merge(conn, prog):
    """Everything derived from the merged catalogue that must exist for new/changed works.  Failures here never fail the job:
    the site degrades gracefully (similar-to falls back to genre/series/author) and the next job or a manual
    `python3 pipeline/similar.py` repairs it."""
    try:
        import derive
        prog("derive", 0, 1, "Linking authors and series", force=True)
        derive.run(conn, log=lambda *a: print(*a, flush=True)); conn.commit()
    except Exception:
        traceback.print_exc()
    try:
        import similar
        prog("neighbours", 0, 1, "Computing similar-book vectors for new works", force=True)
        similar.update_missing(conn, log=lambda *a: print(*a, flush=True))
    except Exception:
        traceback.print_exc()


def run_job(conn, job):
    jid, kind, lid = job["id"], job["kind"], job["lib_id"]
    lib = dict(zip(["id", "slug", "key", "name", "held"], conn.execute("SELECT id,slug,key,name,held FROM library WHERE id=?", (lid,)).fetchone()))
    slug = lib["slug"]
    prog = Progress(conn, jid)
    conn.execute("UPDATE job SET status='running', started=?, pid=? WHERE id=?", (now(), os.getpid(), jid))
    conn.execute("UPDATE library SET status=? WHERE id=?", ("removing" if kind == "remove" else "crawling", lid)); conn.commit()
    moved = []
    try:
        if kind == "remove":
            prog("remove", 0, 1, "Removing availability rows", force=True)
            m = Merger(conn)
            res = m.merge([], replace_lib=lid)
            conn.execute("DELETE FROM library WHERE id=?", (lid,)); conn.commit()
            post_merge(conn, prog)
            msg = f"Removed {lib['name']} ({res['removed']} works only it held were deleted)"
        else:
            crawl.LIBRARIES[slug] = {"name": lib["name"], "key": lib["key"], "held": bool(lib["held"])}
            os.makedirs(crawl.RAW, exist_ok=True); os.makedirs(crawl.STATE, exist_ok=True)
            if kind == "refresh": moved = archive(slug)
            cl = crawl.Client(float(os.environ.get("CRAWL_RPS", "2.0")))
            c = crawl.LibCrawl(cl, slug)
            c.progress_cb = lambda done, total: prog("crawl", done, total or 0)
            c.run()
            if c.st.get("status") != "complete":
                raise RuntimeError(f"crawl {c.st.get('status')}: {c.st.get('blocked_reason', '')}")
            prog("crawl", len(c.seen), c.server_total, force=True)
            recs = [(lid, r) for r in iter_raw(slug) if r.get("type") == "ebook" and r.get("reserve_id")]
            prog("merge", 0, len(recs), f"Merging {len(recs)} records", force=True)
            m = Merger(conn)
            res = m.merge(recs, replace_lib=lid if kind == "refresh" else None,
                          progress=lambda ph, d, t: prog(ph, d, t), log=lambda *a: print(*a, flush=True))
            post_merge(conn, prog)
            cov = f"{len(c.seen)}/{c.server_total}"
            conn.execute("UPDATE library SET status='ready', crawled_at=?, note=? WHERE id=?",
                         (now(), f"crawled {cov} ebooks; {res['new_works']} new works, {res['attached']} matched existing", lid))
            msg = f"{lib['name']}: {len(recs)} ebooks merged ({res['new_works']} new works, {res['attached']} already in catalogue)"
            discard(moved)
        conn.execute("UPDATE job SET status='done', phase='done', finished=?, message=? WHERE id=?", (now(), msg, jid))
        conn.commit()
        print("job", jid, "done:", msg, flush=True)
    except Exception as e:
        traceback.print_exc()
        try: conn.rollback()
        except Exception: pass
        if moved: restore(moved)
        st = "ready" if kind == "refresh" else "error"
        conn.execute("UPDATE library SET status=?, note=? WHERE id=?", (st, f"{kind} failed: {e}"[:300], lid))
        conn.execute("UPDATE job SET status='error', finished=?, message=? WHERE id=?", (now(), str(e)[:500], jid)); conn.commit()


def run_queue():
    os.makedirs(DATA, exist_ok=True)
    lf = open(LOCK, "w")
    try: fcntl.flock(lf, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        print("another worker is already running"); return 0
    conn = connect(); conn.row_factory = None
    conn.execute("PRAGMA busy_timeout=60000")
    # crashed jobs from a previous worker
    conn.execute("UPDATE job SET status='error', message='worker died; use refresh to retry', finished=? WHERE status='running'", (now(),)); conn.commit()
    n = 0
    while True:
        row = conn.execute("SELECT id, kind, lib_id FROM job WHERE status='queued' ORDER BY id LIMIT 1").fetchone()
        if not row: break
        run_job(conn, dict(zip(["id", "kind", "lib_id"], row))); n += 1
    return n


def enqueue(conn, kind, lib_id, slug, name):
    cur = conn.execute("INSERT INTO job(kind, lib_id, slug, name, status, created) VALUES(?,?,?,?, 'queued', ?)",
                       (kind, lib_id, slug, name, now()))
    conn.commit(); return cur.lastrowid


if __name__ == "__main__":
    print("jobs processed:", run_queue())
