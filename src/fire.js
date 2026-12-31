// Verbindet die App mit Firebase (Anmeldung, Datenbank, Fotos) und mit Android.
import { initializeApp, deleteApp } from 'firebase/app';
import { initializeAuth, indexedDBLocalPersistence, inMemoryPersistence, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail, createUserWithEmailAndPassword, deleteUser } from 'firebase/auth';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, getDoc, getDocFromCache, getDocs, setDoc, deleteDoc, onSnapshot, query, where, writeBatch, Timestamp, Bytes, terminate, clearIndexedDbPersistence } from 'firebase/firestore';
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { FileViewer } from '@capacitor/file-viewer';
import { LocalNotifications } from '@capacitor/local-notifications';
import config from './firebase-config.js';

const app = initializeApp(config);
const auth = initializeAuth(app, { persistence: indexedDBLocalPersistence });
auth.languageCode = 'de';
const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager(), cacheSizeBytes: 300 * 1024 * 1024 }) });
const native = Capacitor.isNativePlatform();
const $ = i => document.getElementById(i);
const WEB = 'https://maza1009ttv.github.io/unsere-tiere/', REPO = 'maza1009ttv/unsere-tiere';
const COLS = ['pets', 'entries', 'plans', 'docs', 'people', 'absences', 'info', 'ticks', 'notes', 'costs'];
const PART = 900 * 1024, MAXFILE = 8 * 1024 * 1024;

// Ohne Netz bestätigt Firestore erst später. Nach kurzer Zeit gilt der Eintrag als lokal gespeichert.
function sent(p) {
  let waiting = true;
  const guarded = p.catch(e => { if (waiting) throw e; dispatchEvent(new CustomEvent('late-error', { detail: e })); });
  return Promise.race([guarded, new Promise(r => setTimeout(r, 2500))]).finally(() => { waiting = false; });
}
// Mitglieder dürfen nur Pferdedaten abfragen, die Regeln lehnen alles andere ab
const view = c => { const r = collection(db, c); return fb.me?.role === 'chef' ? r : c === 'pets' ? query(r, where('kind', '==', 'pferd')) : ['entries', 'plans', 'docs'].includes(c) ? query(r, where('pferd', '==', true)) : r; };
const snap = s => ({ id: s.id, exists: s.exists(), data: () => s.data(), metadata: s.metadata });
const dbApi = {
  doc: path => {
    const r = doc(db, path);
    return {
      get: async () => snap(await getDoc(r)),
      set: d => sent(setDoc(r, d)),
      merge: d => sent(setDoc(r, d, { merge: true })),
      delete: () => sent(deleteDoc(r)),
      onSnapshot: (n, e) => onSnapshot(r, { includeMetadataChanges: true }, s => n(snap(s)), e),
    };
  },
  collection: path => ({
    onSnapshot: (n, e) => onSnapshot(view(path), { includeMetadataChanges: true }, q => n({ docs: q.docs.map(snap), metadata: q.metadata }), e),
  }),
};

// Fotos und PDFs: Firestore erlaubt 1 MB pro Dokument, deshalb in Teilen gespeichert.
const newId = () => crypto.randomUUID().replaceAll('-', '');
async function saveFile(id, blob) {
  if (blob.size > MAXFILE) throw { code: 'unsupported_type', message: 'Die Datei ist zu groß. Höchstens 8 MB sind möglich.' };
  const b = new Uint8Array(await blob.arrayBuffer()), n = Math.max(1, Math.ceil(b.length / PART));
  for (let i = 0; i < n; i++) await sent(setDoc(doc(db, `files/${id}/parts/${i}`), { b: Bytes.fromUint8Array(b.slice(i * PART, (i + 1) * PART)) }));
  await sent(setDoc(doc(db, `files/${id}`), { type: blob.type, size: b.length, n }));
}
async function read(path) {
  const r = doc(db, path);
  try { const c = await getDocFromCache(r); if (c.exists()) return c.data(); } catch { /* nicht im Zwischenspeicher */ }
  const s = await getDoc(r);
  if (!s.exists()) throw new Error('fehlt: ' + path);
  return s.data();
}
async function loadBlob(id) {
  const m = await read('files/' + id);
  const parts = await Promise.all(Array.from({ length: m.n }, (_, i) => read(`files/${id}/parts/${i}`)));
  return new Blob(parts.map(p => p.b.toUint8Array()), { type: m.type });
}
const urls = {}, pending = {};
const url = id => pending[id] ||= loadBlob(id).then(b => (urls[id] = URL.createObjectURL(b))).catch(e => { delete pending[id]; throw e; });
const assetsApi = {
  upload: async blob => { const id = newId(); await saveFile(id, blob); pending[id] = Promise.resolve(urls[id] = URL.createObjectURL(blob)); return { id }; },
  delete: async id => {
    const m = await read('files/' + id);
    for (let i = 0; i < m.n; i++) await sent(deleteDoc(doc(db, `files/${id}/parts/${i}`)));
    await sent(deleteDoc(doc(db, 'files/' + id)));
  },
};
const hydrate = () => { for (const im of document.querySelectorAll('img[data-blob]:not([src])')) { if (im.dataset.busy) continue; im.dataset.busy = 1; url(im.dataset.blob).then(u => { im.src = u; }, () => { im.alt = 'Foto gerade nicht verfügbar'; }); } };
new MutationObserver(hydrate).observe(document.documentElement, { childList: true, subtree: true });

const b64 = blob => new Promise((r, n) => { const f = new FileReader(); f.onload = () => r(String(f.result).split(',')[1] || ''); f.onerror = n; f.readAsDataURL(blob); });
const unb64 = (s, type) => { const t = atob(s), a = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) a[i] = t.charCodeAt(i); return new Blob([a], { type }); };
async function toCache(name, blob) { // in Stücken, damit auch große Sicherungen durchgehen
  const step = 768 * 1024; // durch 3 teilbar, damit Base64-Stücke zusammenpassen
  await Filesystem.writeFile({ path: name, directory: Directory.Cache, data: await b64(blob.slice(0, step)) });
  for (let i = step; i < blob.size; i += step) await Filesystem.appendFile({ path: name, directory: Directory.Cache, data: await b64(blob.slice(i, i + step)) });
  return (await Filesystem.getUri({ path: name, directory: Directory.Cache })).uri;
}
function download(href, name) { const a = document.createElement('a'); a.href = href; a.download = name; document.body.append(a); a.click(); a.remove(); }

const fb = window.fb = {
  native, me: null, members: [], mails: {}, invites: [], update: null, apk: `https://github.com/${REPO}/releases/latest/download/Unsere-Tiere.apk`, urls, url,
  async openPdf(id) {
    if (!native) { const w = open('', '_blank'); const u = await url(id); if (w) w.location = u; else download(u, 'Dokument.pdf'); return; }
    await FileViewer.openDocumentFromLocalPath({ path: await toCache('Dokument.pdf', await loadBlob(id)) });
  },
  async backup(day) {
    const out = { format: 'unsere-tiere', version: 1, created: day, data: {}, files: {} };
    let missing = 0;
    for (const c of COLS) { out.data[c] = {}; for (const d of (await getDocs(collection(db, c))).docs) out.data[c][d.id] = d.data(); }
    const ids = [...Object.values(out.data.pets).map(p => p.photo), ...Object.values(out.data.docs).map(d => d.asset)].filter(Boolean);
    for (const id of ids) { try { const b = await loadBlob(id); out.files[id] = { type: b.type, data: await b64(b) }; } catch { missing++; } }
    const blob = new Blob([JSON.stringify(out)], { type: 'application/json' }), name = `Unsere-Tiere-Sicherung-${day}.json`;
    if (native) await Share.share({ title: 'Sicherung Unsere Tiere', files: [await toCache(name, blob)] }).catch(e => { if (!/cancel/i.test(e?.message || '')) throw e; });
    else download(URL.createObjectURL(blob), name);
    return missing;
  },
  async restore(file) {
    let j; try { j = JSON.parse(await file.text()); } catch { throw { user: 'Das ist keine gültige Sicherungsdatei.' }; }
    if (j?.format !== 'unsere-tiere' || !j.data) throw { user: 'Das ist keine Sicherung von „Unsere Tiere“.' };
    let n = 0;
    for (const [id, f] of Object.entries(j.files || {})) if (/^\w+$/.test(id)) await saveFile(id, unb64(f.data, f.type));
    for (const c of COLS) for (const [id, d] of Object.entries(j.data[c] || {})) { await sent(setDoc(doc(db, c, id), d)); n++; }
    return n;
  },
  async addMember(name, email) { // Zweite Verbindung, damit man selbst angemeldet bleibt
    const second = initializeApp(config, 'neu' + Date.now()), a = initializeAuth(second, { persistence: inMemoryPersistence });
    a.languageCode = 'de';
    try {
      const pw = Array.from(crypto.getRandomValues(new Uint8Array(24)), x => x.toString(36)).join('') + 'A1!';
      const u = (await createUserWithEmailAndPassword(a, email, pw)).user;
      await setDoc(doc(db, 'mails/' + u.uid), { email });
      await setDoc(doc(db, 'members/' + u.uid), { name, role: 'mitglied' });
      await sendPasswordResetEmail(a, email);
    } finally { await signOut(a).catch(() => {}); await deleteApp(second).catch(() => {}); }
  },
  // Einladung: langer Zufallscode, gilt 7 Tage und nur einmal (geprüft in firestore.rules)
  async invite(fuer, geraet) {
    if (!navigator.onLine) throw { user: 'Zum Einladen brauchst du Internet.' };
    await sent(setDoc(doc(db, 'invites/' + newId() + newId().slice(0, 8)), { fuer, geraet, by: fb.me.id, usedBy: null, expires: Timestamp.fromMillis(Date.now() + 7 * 864e5) }));
  },
  inviteLink: code => WEB + '#einladung-' + code,
  dropInvite: code => sent(deleteDoc(doc(db, 'invites/' + code))),
  async rename(name) { await sent(setDoc(doc(db, 'members/' + fb.me.id), { name }, { merge: true })); fb.me.name = name; },
  async removeMember(id) { // Ohne Mitgliedseintrag lassen die Regeln niemanden mehr herein
    await deleteDoc(doc(db, 'members/' + id)); await deleteDoc(doc(db, 'mails/' + id));
  },
  setKosten: (id, list) => sent(setDoc(doc(db, 'members/' + id), { kosten: list }, { merge: true })),
  setRole: (id, role) => sent(setDoc(doc(db, 'members/' + id), { role }, { merge: true })),
  async logout() { await signOut(auth); await terminate(db).catch(() => {}); await clearIndexedDbPersistence(db).catch(() => {}); location.reload(); },
  async askNotify() { return native && (await LocalNotifications.requestPermissions()).display === 'granted'; },
  async remind(list) { // list: [{at: Date, title, body}]
    if (!native) return;
    const old = (await LocalNotifications.getPending()).notifications;
    if (old.length) await LocalNotifications.cancel({ notifications: old.map(x => ({ id: x.id })) });
    if (list.length) await LocalNotifications.schedule({ notifications: list.map((x, i) => ({ id: i + 1, title: x.title, body: x.body, schedule: { at: x.at, allowWhileIdle: true } })) });
  },
};

const AUTH = { 'auth/invalid-credential': 'E-Mail oder Passwort stimmt nicht.', 'auth/wrong-password': 'E-Mail oder Passwort stimmt nicht.', 'auth/user-not-found': 'E-Mail oder Passwort stimmt nicht.', 'auth/invalid-email': 'Diese E-Mail-Adresse ist ungültig.', 'auth/too-many-requests': 'Zu viele Versuche. Bitte warte ein paar Minuten.', 'auth/network-request-failed': 'Keine Verbindung zum Internet.', 'auth/user-disabled': 'Dieses Konto ist gesperrt.', 'auth/email-already-in-use': 'Für diese E-Mail gibt es schon ein Konto.' };
fb.authText = e => AUTH[e?.code] || 'Das hat nicht geklappt. Bitte versuche es noch einmal.';
const say = (m, good) => { $('lmsg').textContent = m; $('lmsg').className = good ? '' : 'late'; $('lmsg').hidden = !m; };
const showLogin = blocked => { $('login').hidden = false; $('lform').hidden = blocked; $('lout').hidden = !blocked; $('lwait').hidden = true; };

let code = /^#einladung-(\w{20,64})$/.exec(location.hash)?.[1], joining = false;
async function redeem(user, name) {
  const inv = doc(db, 'invites/' + code), me = doc(db, 'members/' + user.uid);
  if ((await getDoc(me)).exists()) return true; // schon Mitglied
  const i = (await getDoc(inv)).data();
  if (!i || i.usedBy || i.expires.toMillis() < Date.now()) return false;
  const b = writeBatch(db);
  b.set(me, { name, role: 'mitglied', invite: code });
  b.set(doc(db, 'mails/' + user.uid), { email: user.email });
  b.update(inv, { usedBy: user.uid });
  await b.commit();
  return true;
}
let ready; const access = new Promise(r => { ready = r; });
async function admit(user) {
  const ref = doc(db, 'members/' + user.uid);
  let s; try { s = await getDoc(ref); } catch { return 'offline'; }
  let m = s.data();
  if (!m && s.metadata.fromCache) return 'offline';
  if (!m) { // Nur die in den Regeln eingetragenen Verwalter dürfen sich selbst eintragen
    m = { name: (user.email || '').split('@')[0], role: 'chef' };
    try { await setDoc(ref, m); } catch { return 'no'; }
  }
  if (!['chef', 'mitglied'].includes(m.role)) return 'no';
  fb.me = { id: user.uid, ...m, email: user.email };
  return 'ok';
}
document.addEventListener('DOMContentLoaded', () => {
  onAuthStateChanged(auth, async user => {
    if (joining) return;
    if (!user) { if (!code) return showLogin(false); $('login').hidden = false; $('lwait').hidden = true; $('jform').hidden = false; return; }
    if (code) { code = null; history.replaceState(null, '', location.pathname); }
    const r = await admit(user);
    if (r === 'ok') { $('login').hidden = true; say(''); ready(); return; }
    showLogin(true);
    say(r === 'no' ? `${user.email} ist noch nicht freigeschaltet. Bitte frag die Verwalter der App.` : 'Für die erste Anmeldung brauchst du Internet. Öffne die App danach noch einmal.');
  });
  $('lform').onsubmit = async e => {
    e.preventDefault(); say(''); $('lgo').disabled = true;
    try { await signInWithEmailAndPassword(auth, $('lmail').value.trim(), $('lpw').value); $('lpw').value = ''; } catch (x) { say(fb.authText(x)); }
    $('lgo').disabled = false;
  };
  $('jhave').onclick = () => { $('jform').hidden = true; say(''); showLogin(false); };
  $('jform').onsubmit = async e => {
    e.preventDefault(); say('');
    const name = $('jname').value.trim().slice(0, 60), mail = $('jmail').value.trim(), pw = $('jpw').value;
    if (!name || !mail) return say('Bitte Name und E-Mail ausfüllen.');
    if (pw.length < 8) return say('Das Passwort braucht mindestens 8 Zeichen.');
    joining = true; $('jgo').disabled = true;
    let fresh = null;
    try {
      let user;
      try { user = fresh = (await createUserWithEmailAndPassword(auth, mail, pw)).user; }
      catch (x) { if (x?.code !== 'auth/email-already-in-use') throw x; user = (await signInWithEmailAndPassword(auth, mail, pw)).user; }
      if (!await redeem(user, name)) throw { user: 'Diese Einladung ist abgelaufen oder wurde schon benutzt. Bitte lass dir eine neue schicken.' };
      fresh = null; code = null; history.replaceState(null, '', location.pathname);
      const r = await admit(user); if (r !== 'ok') throw { user: r === 'no' ? 'Dieses Konto ist gesperrt. Bitte frag die Verwalter der App.' : 'Fast fertig. Bitte lade die Seite noch einmal neu.' };
      $('jpw').value = ''; $('jform').hidden = true; $('jdone').hidden = false;
      const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
      $('jand').hidden = !/Android/i.test(navigator.userAgent); $('jios').hidden = !ios; $('japk').href = fb.apk;
    } catch (x) {
      if (fresh) await deleteUser(fresh).catch(() => {}); else if (auth.currentUser) await signOut(auth).catch(() => {});
      say(x?.user || (x?.code === 'auth/invalid-credential' ? 'Für diese E-Mail gibt es schon ein Konto, aber das Passwort passt nicht.' : x?.code === 'auth/weak-password' ? 'Bitte wähle ein stärkeres Passwort.' : fb.authText(x)));
    }
    joining = false; $('jgo').disabled = false;
  };
  $('jweb').onclick = () => { $('login').hidden = true; ready(); };
  $('lreset').onclick = async () => {
    const m = $('lmail').value.trim(); if (!m) return say('Trag zuerst oben deine E-Mail-Adresse ein.');
    try { await sendPasswordResetEmail(auth, m); say('Falls es das Konto gibt, ist eine E-Mail unterwegs. Schau auch im Spam-Ordner nach.', true); } catch (x) { say(fb.authText(x)); }
  };
  $('lout').onclick = () => fb.logout();
});
window.claude = { use: async n => { await access; return n === 'db' ? dbApi : n === 'assets' ? assetsApi : null; } };
access.then(async () => {
  onSnapshot(collection(db, 'members'), q => { fb.members = q.docs.map(d => ({ id: d.id, ...d.data() })); fb.me.kosten = fb.members.find(m => m.id === fb.me.id)?.kosten || []; dispatchEvent(new Event('members')); }, () => {});
  if (fb.me.role === 'chef') {
    onSnapshot(collection(db, 'mails'), q => { fb.mails = Object.fromEntries(q.docs.map(d => [d.id, d.data().email])); dispatchEvent(new Event('members')); }, () => {});
    // E-Mail-Adressen aus früheren Versionen in den geschützten Bereich verschieben
    getDocs(collection(db, 'members')).then(async q => { for (const d of q.docs) { const { email, ...rest } = d.data(); if (email) { await setDoc(doc(db, 'mails/' + d.id), { email }); await setDoc(doc(db, 'members/' + d.id), rest); } } }).catch(() => {});
  }
  if (fb.me.role === 'chef') onSnapshot(collection(db, 'invites'), q => { fb.invites = q.docs.map(d => ({ id: d.id, ...d.data(), until: d.data().expires?.toDate() })).filter(i => !i.usedBy); dispatchEvent(new Event('members')); }, () => {});
  if (native) try { // Gibt es bei GitHub eine neuere APK?
    const mine = +(await App.getInfo()).build, r = await (await fetch(`https://api.github.com/repos/${REPO}/releases/latest`)).json();
    const n = +/^v1\.(\d+)$/.exec(r.tag_name)?.[1];
    if (n > mine && r.assets?.some(a => a.name === 'Unsere-Tiere.apk')) { fb.update = r.tag_name.slice(1); dispatchEvent(new Event('members')); }
  } catch { /* ohne Netz kein Hinweis */ }
});

if (native) App.addListener('backButton', () => {
  const d = [...document.querySelectorAll('dialog[open]')].pop();
  if (d) { if (d.dispatchEvent(new Event('cancel', { cancelable: true }))) d.close(); } else if (location.hash.length > 1) location.hash = ''; else App.minimizeApp();
});
