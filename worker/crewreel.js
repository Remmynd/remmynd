// The crew reel: short proof loops that people in a crew choose to share with it after they make it. Each clip is
// scrambled on the phone with a key made from the reminder's link (which this server never sees), so the server keeps
// only bytes it can't open: who in the crew added it (their random crew id), when, and its size. Only signed-in
// members of the crew can list or fetch clips. Every clip is deleted 7 days after it's added, and all of them go
// with the crew.
//
//   POST /api/crew/<id>/reel                 {}       the clips: [{ id, by, name, at, mine }]
//   POST /api/crew/<id>/reel/add             bytes    add a scrambled clip (members only, small, a few a day)
//   GET  /api/crew/<id>/reel/<clip>                   the scrambled bytes (members only)
//   POST /api/crew/<id>/reel/<clip>/delete   {}       take your own clip down

const DAY = 864e5;
export const REEL = { bytes: 600 * 1024, keep: 7 * DAY, perCrew: 60, perDay: 5 };
const CLIP = /^[a-f0-9]{20}$/;

export const REEL_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS crew_reel (id TEXT PRIMARY KEY, crew TEXT NOT NULL, mid TEXT NOT NULL, user_id TEXT NOT NULL, at INTEGER NOT NULL, size INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS crew_reel_crew ON crew_reel (crew, at)",
  "CREATE INDEX IF NOT EXISTS crew_reel_at ON crew_reel (at)"
];

let ready = null;
export function reelStore(db) {
  const st = (sql, ...a) => db.prepare(sql).bind(...a);
  const all = async (sql, ...a) => (await st(sql, ...a).all()).results || [];
  return {
    ready: () => (ready ||= db.batch(REEL_SCHEMA.map(s => db.prepare(s))).catch(e => { ready = null; throw e; })),
    list: crew => all("SELECT id, mid, user_id, at FROM crew_reel WHERE crew = ? ORDER BY at", crew),
    clip: (crew, id) => st("SELECT * FROM crew_reel WHERE crew = ? AND id = ?", crew, id).first(),
    add: c => st("INSERT INTO crew_reel (id, crew, mid, user_id, at, size) VALUES (?, ?, ?, ?, ?, ?)", c.id, c.crew, c.mid, c.user_id, c.at, c.size).run(),
    remove: id => st("DELETE FROM crew_reel WHERE id = ?", id).run(),
    countSince: async (user, since) => ((await st("SELECT COUNT(*) AS n FROM crew_reel WHERE user_id = ? AND at > ?", user, since).first()) || {}).n || 0,
    /** Clips older than `before`, and clips whose crew is gone: [{ id, crew }]. */
    old: before => all("SELECT id, crew FROM crew_reel WHERE at < ? OR crew NOT IN (SELECT id FROM crews) LIMIT 200", before),
    ofUser: user => all("SELECT id, crew FROM crew_reel WHERE user_id = ?", user)
  };
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const clipId = () => [...crypto.getRandomValues(new Uint8Array(10))].map(b => b.toString(16).padStart(2, "0")).join("");
const key = (crew, id) => "reel/" + crew + "/" + id;

/** The reel part of a crew request. `me` is the caller's membership row (or null); returns null for other paths. */
export async function handleReel(request, env, url, { crew, me, parts, now, deps = {} }) {
  if (parts[1] !== "reel") return null;
  const store = deps.reel || reelStore(env.DB), bucket = deps.files || env.CHAT_FILES;
  await store.ready();
  if (!me) return json({ error: "Join the crew first." }, 403);
  const id = crew.id;

  // The scrambled bytes back: never cached, never run as anything.
  if (request.method === "GET" && parts.length === 3 && CLIP.test(parts[2])) {
    const c = await store.clip(id, parts[2]);
    const obj = c && bucket && await bucket.get(key(id, c.id));
    if (!obj) return json({ error: "Not found." }, 404);
    return new Response(obj.body, { headers: { "content-type": "application/octet-stream", "cache-control": "no-store", "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox", "content-disposition": "attachment" } });
  }
  if (request.method !== "POST") return json({ error: "Use POST." }, 405);
  if (request.headers.get("origin") !== url.origin) return json({ error: "Cross-site requests aren't allowed." }, 403);

  if (parts.length === 2) {
    const members = deps.members || [];
    const names = Object.fromEntries(members.map(m => [m.mid, m.name]));
    const clips = (await store.list(id)).filter(c => c.at > now - REEL.keep);
    return json({ clips: clips.map(c => ({ id: c.id, by: c.mid, name: names[c.mid] || "Someone", at: c.at, ...(c.user_id === me.user_id ? { mine: true } : {}) })) });
  }

  if (parts.length === 3 && parts[2] === "add") {
    if (!bucket) return json({ error: "Clips aren't set up on this server." }, 503);
    const len = Number(request.headers.get("content-length") || 0);
    if (len > REEL.bytes) return json({ error: "That clip is too big." }, 413);
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length < 29) return json({ error: "That clip is empty." }, 400);
    if (bytes.length > REEL.bytes) return json({ error: "That clip is too big." }, 413);
    if ((await store.list(id)).length >= REEL.perCrew) return json({ error: "This crew's reel is full for now." }, 403);
    if (await store.countSince(me.user_id, now - DAY) >= REEL.perDay) return json({ error: "That's " + REEL.perDay + " clips today. Try again tomorrow." }, 429);
    const c = { id: clipId(), crew: id, mid: me.mid, user_id: me.user_id, at: now, size: bytes.length };
    await bucket.put(key(id, c.id), bytes);
    await store.add(c);
    return json({ clip: { id: c.id, by: c.mid, at: c.at, mine: true } });
  }

  if (parts.length === 4 && parts[3] === "delete" && CLIP.test(parts[2])) {
    const c = await store.clip(id, parts[2]);
    if (!c) return json({ error: "Not found." }, 404);
    if (c.user_id !== me.user_id) return json({ error: "You can only take down your own clip." }, 403);
    if (bucket) await bucket.delete(key(id, c.id));
    await store.remove(c.id);
    return json({ deleted: true });
  }
  return json({ error: "Not found." }, 404);
}

/** Every minute: clips over 7 days old, or whose crew is gone, are deleted with their bytes. */
export async function cleanReel(env, now = Date.now(), deps = {}) {
  if (!env.DB && !deps.reel) return 0;
  const store = deps.reel || reelStore(env.DB), bucket = deps.files || env.CHAT_FILES;
  await store.ready();
  const old = await store.old(now - REEL.keep);
  for (const c of old) { if (bucket) await bucket.delete(key(c.crew, c.id)); await store.remove(c.id); }
  return old.length;
}

/** An account's clips, deleted with the account. */
export async function deleteUserReel(env, user, deps = {}) {
  const store = deps.reel || reelStore(env.DB), bucket = deps.files || env.CHAT_FILES;
  await store.ready();
  for (const c of await store.ofUser(user)) { if (bucket) await bucket.delete(key(c.crew, c.id)); await store.remove(c.id); }
}
