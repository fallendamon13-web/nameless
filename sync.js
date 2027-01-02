'use strict';
/* Keeps devices the same through a private GitHub repo. One small file per character, chat, persona and wallpaper.
   base = what both sides had after the last sync, so we can tell who changed what.
   The OpenRouter key and the GitHub token stay on the device and are never uploaded. */
const Sync = (() => {
  const REPO = 'nameless-data', KEEP = ['rules', 'ctx', 'maxTok', 'daily', 'temp', 'think', 'theme', 'custom', 'personaId', 'model', 'models', 'sort'];
  const OURS = /^((chars|chats|personas|walls|rules|spend)\/[^/]+|settings|prefs)\.json$/, PREFS = ['setId', 'autoMem', 'reflect', 'mindModel'], V = 2; // V goes up when there are new kinds of files, so everything is looked at again
  let st = null, running = null, applying = null, last = 0, dirty = false, timer = 0, note = '', bad = false; const watchers = new Set();
  const say = (t, b) => { note = t; bad = !!b; for (const w of watchers) w.isConnected ? w.paint() : watchers.delete(w); };
  const raw = (s, v) => tx(s, 'readwrite', o => o.put(v)), rawDel = (s, id) => tx(s, 'readwrite', o => o.delete(id));
  const keep = () => raw('kv', { ...st, id: 'sync' });
  const fail = (m, again) => Object.assign(new Error(m), { again });

  async function api(path, method, body, accept) {
    let r; try { r = await fetch('https://api.github.com' + path, { method: method || 'GET', cache: 'no-store', headers: { Authorization: 'Bearer ' + st.token, Accept: accept || 'application/vnd.github+json', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) }); }
    catch { throw fail('No connection to GitHub. It will try again by itself.'); }
    if (r.ok) return accept ? r.text() : r.json();
    const e = fail(r.status === 401 ? 'GitHub doesn’t accept this token anymore. Disconnect and paste a new one.' : r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0' || r.status === 429 ? 'GitHub needs a short break. It will try again by itself.' : r.status === 403 ? 'This token isn’t allowed to save. It needs Contents: Read and write.' : 'GitHub answered with error ' + r.status + '. It will try again by itself.');
    e.status = r.status; throw e;
  }
  async function shaOf(text) { const b = new TextEncoder().encode(text), h = new TextEncoder().encode('blob ' + b.length + '\0'), a = new Uint8Array(h.length + b.length); a.set(h); a.set(b, h.length); return [...new Uint8Array(await crypto.subtle.digest('SHA-1', a))].map(x => x.toString(16).padStart(2, '0')).join(''); }
  const name = (kind, id) => kind + '/' + encodeURIComponent(id) + '.json';
  // everything on this device, as files
  async function snap() {
    const [chars, chats, logs, kv] = await Promise.all([all('chars'), all('chats'), all('logs'), all('kv')]), lg = Object.fromEntries(logs.map(l => [l.id, l])), out = {};
    const add = async (p, v) => { const text = JSON.stringify(v); out[p] = { text, sha: await shaOf(text) }; };
    for (const c of chars) await add(name('chars', c.id), c);
    for (const { draft, ...c } of chats) if (lg[c.id]) await add(name('chats', c.id), { chat: c, msgs: lg[c.id].msgs });
    for (const x of kv) { if (x.id.startsWith('persona:')) await add(name('personas', x.id.slice(8)), x); else if (x.id.startsWith('wall:')) await add(name('walls', x.id.slice(5)), x); else if (x.id.startsWith('rules:')) await add(name('rules', x.id.slice(6)), x); else if (x.id.startsWith('spend:')) await add(name('spend', x.id.slice(6)), x); }
    const s = kv.find(x => x.id === 'settings'); if (s && s.setId) await add('prefs.json', Object.fromEntries(PREFS.filter(k => s[k] !== undefined).map(k => [k, s[k]]))); if (s) await add('settings.json', Object.fromEntries(KEEP.filter(k => s[k] !== undefined).map(k => [k, s[k]])));
    return out;
  }
  async function write(p, text) {
    const [kind, file] = p.split('/'), id = file && decodeURIComponent(file.slice(0, -5)), v = text == null ? null : JSON.parse(text);
    if (kind === 'chars') return v ? raw('chars', v) : rawDel('chars', id);
    if (kind === 'personas') return v ? raw('kv', v) : rawDel('kv', 'persona:' + id);
    if (kind === 'rules' || kind === 'spend') return v ? raw('kv', v) : rawDel('kv', kind + ':' + id);
    if (kind === 'walls') return v ? raw('kv', v) : rawDel('kv', 'wall:' + id);
    if (kind === 'chats') { if (!v) { await rawDel('logs', id); return rawDel('chats', id); } const old = await get('chats', id); await raw('logs', { id, msgs: v.msgs }); return raw('chats', { ...v.chat, draft: old && old.draft || '' }); }
    if (v) { const s = await get('kv', 'settings') || { ...DEFAULTS, personas: undefined }; delete s.personas; for (const k of kind === 'prefs.json' ? PREFS : KEEP) if (v[k] !== undefined) s[k] = v[k]; return raw('kv', s); }
  }
  const covers = (a, b) => b.msgs.every(m => { const w = a.msgs.find(x => x.id === m.id); return w && m.swipes.every(s => w.swipes.some(y => y.text === s.text)); }) && ['memory', 'secret'].every(k => !b.chat[k] || b.chat[k] === a.chat[k]) && (b.chat.facts || []).every(f => (a.chat.facts || []).some(x => x.text === f.text));
  // both devices changed the same thing. Returns what to keep, plus a copy of a chat that would otherwise lose something
  function settle(p, mine, theirs) {
    const a = JSON.parse(mine), b = JSON.parse(theirs), kind = p.split('/')[0];
    if (kind === 'chats') {
      const local = (a.chat.updated || 0) > (b.chat.updated || 0) || (a.chat.updated === b.chat.updated && covers(a, b)), win = local ? a : b, lose = local ? b : a; let copy = null;
      if (!covers(win, lose)) { const id = uid(); copy = [name('chats', id), JSON.stringify({ chat: { ...lose.chat, id, title: (lose.chat.title || 'Chat') + ' (other device)' }, msgs: lose.msgs })]; }
      return { local, copy };
    }
    if (kind === 'settings.json') { b.models = [...new Set([...(b.models || []), ...(a.models || [])])]; if (!b.model) b.model = a.model; return { local: false, text: JSON.stringify(b) }; }
    if (kind === 'prefs.json') return { local: false }; if (kind === 'spend') return { local: true };
    return { local: (a.mod || 0) > (b.mod || 0) };
  }
  const view = () => location.hash.slice(1).split('/');
  const calm = () => !writing && $('#sheet').hidden && $('#ask').hidden && !['edit', 'persona'].includes(view()[0]);
  const many = async (list, f) => { let i = 0; await Promise.all(Array.from({ length: 6 }, async () => { while (i < list.length) await f(list[i++]); })); };

  async function round() {
    const at = '/repos/' + st.repo; let ref;
    try { ref = (await api(`${at}/git/ref/heads/${st.branch}`)).object.sha; }
    catch (e) { if (e.status !== 409 && e.status !== 404) throw e; ref = (await api(`${at}/contents/README.md`, 'PUT', { message: 'Start', content: btoa('Saved by Nameless. Do not edit by hand.'), branch: st.branch })).commit.sha; }
    const wished = new Set((await all('kv')).filter(x => x.id.startsWith('gone:')).map(x => x.id.slice(5))), base = { ...(st.base || {}) }, L = await snap(); let R = base, tree;
    if (ref !== st.head || st.v !== V) {
      tree = (await api(`${at}/git/commits/${ref}`)).tree.sha; const t = await api(`${at}/git/trees/${tree}?recursive=1`); if (t.truncated) throw fail('There is too much in the sync folder to read at once.');
      R = {}; for (const f of t.tree) if (f.type === 'blob' && OURS.test(f.path)) R[f.path] = f.sha;
    }
    R = { ...R };
    // only what she deleted herself gets deleted elsewhere. Anything that just vanished (cleared browser data) comes back
    for (const p in base) if (!L[p] && !wished.has(p)) delete base[p];
    const B = Object.keys(base), lost = B.filter(p => !R[p]); if (lost.length > 7 && lost.length > B.length / 2) lost.forEach(p => delete base[p]); // sync folder emptied by hand
    const pull = {}, push = {}, both = [];
    for (const p of new Set([...Object.keys(L), ...Object.keys(R), ...Object.keys(base)])) {
      const l = L[p] && L[p].sha, r = R[p], b = base[p]; if (l === r) continue;
      if (l === b) pull[p] = null; else if (r === b) push[p] = l ? L[p].text : null; else if (!l) pull[p] = null; else if (!r) push[p] = L[p].text; else both.push(p);
    }
    const need = [...Object.keys(pull).filter(p => R[p]), ...both], got = {}; if (need.length > 3) say('Getting ' + need.length + ' things from your other device…');
    await many(need, async p => { got[p] = await api(`${at}/git/blobs/${R[p]}`, 'GET', null, 'application/vnd.github.raw+json'); });
    const next = { ...R }, todo = new Map(); let more = false;
    for (const p in pull) todo.set(p, got[p] ?? null);
    for (const p of both) { const s = settle(p, L[p].text, got[p]); if (s.copy) { todo.set(...s.copy); more = true; } if (s.local) push[p] = L[p].text; else { todo.set(p, s.text || got[p]); if (s.text && s.text !== got[p]) more = true; } }
    if (todo.size) {
      const now = await snap(); for (const p of todo.keys()) if ((now[p] && now[p].sha) !== (L[p] && L[p].sha)) throw fail('', true);
      if (!calm()) throw fail('Waiting until you’re done here.');
      let done; applying = new Promise(r => done = r);
      try { for (const [p, text] of todo) await write(p, text); st.base = { ...base }; for (const p of todo.keys()) { if (R[p]) st.base[p] = R[p]; else delete st.base[p]; } st.head = ''; await keep(); await refresh([...todo.keys()]); try { chan && chan.postMessage({ pulled: [...todo.keys()] }); } catch {} }
      finally { applying = null; done(); }
    }
    const list = Object.keys(push);
    if (list.length) {
      if (list.length > 3) say('Saving ' + list.length + ' things…');
      if (!tree) tree = (await api(`${at}/git/commits/${ref}`)).tree.sha;
      const parts = [[]]; let size = 0;
      for (const p of list) { const t = push[p]; if (size && size + (t || '').length > 2.5e6) { parts.push([]); size = 0; } size += (t || '').length; parts[parts.length - 1].push({ path: p, mode: '100644', type: 'blob', ...(t == null ? { sha: null } : { content: t }) }); if (t == null) delete next[p]; else next[p] = L[p].sha; }
      for (const part of parts) tree = (await api(`${at}/git/trees`, 'POST', { base_tree: tree, tree: part })).sha;
      const c = await api(`${at}/git/commits`, 'POST', { message: 'Sync', tree, parents: [ref] });
      try { await api(`${at}/git/refs/heads/${st.branch}`, 'PATCH', { sha: c.sha, force: false }); } catch (e) { if (e.status === 422 || e.status === 409) throw fail('', true); throw e; }
      ref = c.sha;
    }
    st.base = next; st.head = ref; st.v = V; await keep(); for (const p of wished) await rawDel('kv', 'gone:' + p); return more;
  }
  // show what came in, without losing a half-typed message
  async function refresh(paths) {
    const has = k => paths.some(p => p.startsWith(k)), [v, id] = view(); await loadS(); if (v !== 'chat') applyLook();
    if (v === 'chat') {
      const chat = await get('chats', id);
      if (paths.includes(name('chats', id)) || (chat && (paths.includes(name('chars', chat.charId)) || paths.includes(name('walls', chat.charId)))) || has('personas/') || has('settings') || has('rules/') || has('prefs')) {
        const box = $('.bar textarea'), typed = box ? box.value : ''; leave = null; await route(); const b = $('.bar textarea'); if (b && typed) { b.value = typed; b.dispatchEvent(new Event('input')); }
        if (paths.includes(name('chats', id))) toast('Caught up with your other device');
      } else { drawNav().catch(() => {}); if (tick) tick(); }
    } else if (paths.every(p => p.startsWith('spend/'))) return; else if (v !== 'settings' && v !== 'edit' && v !== 'persona') await route(); else drawNav().catch(() => {});
  }
  function run() {
    if (!st) return Promise.resolve(); if (running) return running;
    const work = async () => {
      st = await get('kv', 'sync'); if (!st) return; dirty = false; clearTimeout(timer); say('Syncing…');
      try { for (let i = 0; i < 6; i++) { try { if (!await round()) break; } catch (e) { if (!e.again || i === 5) throw e; } } last = Date.now(); say(''); }
      catch (e) { dirty = true; say(e.message || 'Sync didn’t finish. It will try again by itself.', e.status === 401 || e.status === 403); clearTimeout(timer); timer = setTimeout(() => run(), 20000); }
    };
    running = (navigator.locks ? navigator.locks.request('nameless-sync', { ifAvailable: true }, l => l ? work() : undefined) : work()).catch(() => {}).finally(() => { running = null; });
    return running;
  }
  // called on every save: wait until things are quiet, then send
  function poke(store, id) { if (!st || id === 'dev' || id === 'sync') return; dirty = true; clearTimeout(timer); const go = () => { if (writing || running) timer = setTimeout(go, 3000); else run(); }; timer = setTimeout(go, 5000); }
  // remember a real delete
  async function gone(store, id) { if (!st) return; const p = store === 'chars' || store === 'chats' ? name(store, id) : store === 'kv' && id.startsWith('persona:') ? name('personas', id.slice(8)) : store === 'kv' && id.startsWith('wall:') ? name('walls', id.slice(5)) : store === 'kv' && id.startsWith('rules:') ? name('rules', id.slice(6)) : ''; if (p && (st.base || {})[p]) await raw('kv', { id: 'gone:' + p }); }
  // before a reply: make sure this chat isn't behind the other device
  async function fresh() { if (applying) await applying; if (st && Date.now() - last > 20000) await Promise.race([run(), new Promise(r => setTimeout(r, 6000))]); if (applying) await applying; }
  async function start() {
    st = await get('kv', 'sync') || null; run();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' || dirty) run(); }); addEventListener('online', () => run());
    setInterval(() => { if (st && document.visibilityState === 'visible' && !writing) run(); }, 45000);
  }
  async function connect(token) {
    st = { token }; 
    try {
      let me, r; try { me = (await api('/user')).login; } catch (e) { if (e.status === 401) throw fail('GitHub doesn’t know this token. Check that you copied all of it. It starts with github_pat_'); throw e; }
      try { r = await api(`/repos/${me}/${REPO}`); } catch (e) { if (e.status === 404 || e.status === 403) throw fail(`This token can’t see a repo called ${REPO} on ${me}. Check step 1, and that the token was given access to it in step 2.`); throw e; }
      if (!r.private) throw fail(`${REPO} is public, so anyone could read your chats. Make it private on GitHub first.`);
      st = { token, repo: r.full_name, branch: r.default_branch || 'main', base: {}, head: '' }; await keep();
    } catch (e) { st = null; throw e; }
    await run(); if (bad) { const m = note; await off(); throw fail(m); }
  }
  async function off() { st = null; clearTimeout(timer); await rawDel('kv', 'sync'); }
  function panel() {
    const el = h('div'), p = h('p', { cls: 'hint', role: 'status' });
    const ago = () => { const s = Math.round((Date.now() - last) / 1000); return !last ? '' : s < 60 ? 'Up to date.' : `Last synced ${Math.round(s / 60)} min ago.`; };
    p.paint = () => { p.textContent = note || ago(); p.style.color = bad ? 'var(--warn)' : ''; }; watchers.add(p);
    const draw = () => {
      if (st && st.repo) { p.paint(); return el.replaceChildren(h('p', { cls: 'hint' }, 'On. This device keeps up with every device connected to ' + st.repo + '.'), p, h('div', { cls: 'pair' }, h('button', { cls: 'btn', onclick: async () => { await run(); p.paint(); } }, 'Sync now'), h('button', { cls: 'btn', onclick: async () => { if (await sure('Stop syncing on this device? Nothing gets deleted.')) { await off(); note = ''; draw(); } } }, 'Disconnect'))); }
      const link = (u, t) => h('a', { cls: 'btn', href: u, target: '_blank', rel: 'noopener' }, t), t = inp('', { type: 'password', placeholder: 'github_pat_…', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'GitHub token' }), out = h('p', { cls: 'hint', role: 'status' });
      const b = h('button', { cls: 'btn main', onclick: async () => { const v = t.value.trim(); if (!v) return out.textContent = 'Paste the token first.'; b.disabled = true; out.textContent = 'Connecting. The first time can take a minute…'; try { await connect(v); toast('Connected'); draw(); } catch (e) { out.textContent = e.message; b.disabled = false; } } }, 'Connect');
      el.replaceChildren(h('p', { cls: 'hint' }, 'Play on one device, carry on with another. Your characters, chats, personas and settings go through a private folder on your own GitHub. Your OpenRouter key stays on this device.'),
        h('p', {}, h('b', {}, '1. '), 'Make the private folder. You do this once, not on every device.'), link('https://github.com/new?name=' + REPO + '&visibility=private', 'Open GitHub: new repo'), h('p', { cls: 'hint' }, 'Keep the name ' + REPO + ', check that Private is chosen, press Create repository.'),
        h('p', {}, h('b', {}, '2. '), 'Make a token for this device.'), link('https://github.com/settings/personal-access-tokens/new?name=Nameless&description=Nameless+sync&expires_in=365&contents=write', 'Open GitHub: new token'), h('p', { cls: 'hint' }, 'Choose Only select repositories, pick ' + REPO + ', then Generate token and copy it.'),
        h('p', {}, h('b', {}, '3. '), 'Paste it here.'), t, b, out);
    };
    draw(); return el;
  }
  return { start, poke, gone, fresh, panel, refresh, run, connect, get on() { return !!st; } };
})();
