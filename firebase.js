/* SafePay Guard OS - Firebase backend (real accounts + live shared database)
   Free "Spark" plan only. Setup steps: see FIREBASE_SETUP.md.
   Security lives in firestore.rules - the checks in this file are for a good UX,
   the rules are what actually protect the data.

   Loaded as an ES module. When ready it sets window.SafePayBackend and fires the
   "spg-backend-ready" event, which app.js listens for.

   The apiKey below is a public identifier, not a secret (Firebase web keys are meant
   to ship in the page). Lock it to your domains in Google Cloud -> Credentials. */

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth, connectAuthEmulator, setPersistence, browserLocalPersistence, onAuthStateChanged,
  createUserWithEmailAndPassword, signInWithEmailAndPassword, signInWithPopup, GoogleAuthProvider,
  sendEmailVerification, sendPasswordResetEmail, signOut, deleteUser
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, deleteDoc, collection,
  query, where, orderBy, limit, getDocs, writeBatch, serverTimestamp, increment,
  Timestamp, getCountFromServer
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { initializeAppCheck, ReCaptchaV3Provider } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app-check.js';

const firebaseConfig = {
  apiKey: "AIzaSyCBYmXPg4gh1Nj6GF3LxFQIBQE2LgBJi-0",
  authDomain: "safepay-guard.firebaseapp.com",
  projectId: "safepay-guard",
  storageBucket: "safepay-guard.firebasestorage.app",
  messagingSenderId: "230405982569",
  appId: "1:230405982569:web:b67dcefc891550287695f8"
};

/* Optional bot protection. Paste your reCAPTCHA v3 SITE key here (FIREBASE_SETUP.md, step 6)
   to turn on Firebase App Check. Leave empty to run without it. */
const APP_CHECK_SITE_KEY = "";

const SPG_CITIES = ['delhi', 'mumbai', 'kolkata', 'hyderabad', 'bengaluru', 'chennai', 'other'];
const SPG_REASONS = { kyc: 'Fake KYC / bank', upi: 'UPI collect / refund', lottery: 'Lottery / prize', arrest: 'Digital arrest / police', job: 'Job / investment', other: 'Other scam' };
const SPG_KNOWN_AT = 3;        // distinct reporters before a number shows as "known scam"
const SPG_COOLDOWN_S = 20;     // must match firestore.rules

const app = initializeApp(firebaseConfig);
if (APP_CHECK_SITE_KEY) initializeAppCheck(app, { provider: new ReCaptchaV3Provider(APP_CHECK_SITE_KEY), isTokenAutoRefreshEnabled: true });
const auth = getAuth(app);
// The project's Firestore database was created with the ID "default" (not the usual "(default)").
const FIRESTORE_DB_ID = 'default';
const db = getFirestore(app, FIRESTORE_DB_ID);
// Local testing against the Firebase emulators: set window.SPG_EMULATOR = true before this script.
if (window.SPG_EMULATOR) { connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true }); connectFirestoreEmulator(db, '127.0.0.1', 8080); }
setPersistence(auth, browserLocalPersistence).catch(() => {});

/* ---------- privacy helpers ---------- */
// Strip anything that could identify a person before a message leaves the device.
function spgRedact(text) {
  return String(text || '')
    .replace(/[A-Za-z0-9._-]+@[A-Za-z0-9.-]+/g, '[id removed]')                 // UPI IDs + emails
    .replace(/(\+?\d[ -]?){8,}\d/g, '[number removed]')                          // phones, cards, accounts
    .replace(/\b\d{4,8}\b(?=[^\d]{0,30}(otp|pin|code))/gi, '[code removed]')     // OTP-like codes
    .replace(/\b(otp|pin|code)\b([^\d]{0,12})\d{4,8}\b/gi, '$1$2[code removed]')
    .slice(0, 500);
}
function spgNormNumber(x) {
  let n = String(x || '').replace(/[^0-9a-z]/gi, '').toUpperCase();
  if (/^\d+$/.test(n)) { if (n.length === 12 && n.startsWith('91')) n = n.slice(2); if (n.length === 11 && n.startsWith('0')) n = n.slice(1); }
  return n;
}
function spgMask(norm) {
  if (/^\d+$/.test(norm)) {
    if (norm.length <= 5) return '•'.repeat(norm.length);
    return (norm.length === 10 ? '+91 ' : '') + norm.slice(0, 2) + '••• ••' + norm.slice(-3);
  }
  return norm.slice(0, 24); // business sender IDs (e.g. VMKYCUPD) are not personal
}
async function spgHash(norm) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('spg1:' + norm));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}
function spgCleanCity(c) { c = String(c || '').toLowerCase(); return SPG_CITIES.indexOf(c) >= 0 ? c : 'other'; }
function spgErr(code, msg) { return Object.assign(new Error(msg), { code }); }
function spgNiceError(e) {
  const code = (e && e.code) || '';
  const map = {
    'permission-denied': 'Not allowed. Verify your email, wait ' + SPG_COOLDOWN_S + 's between reports, and leave out personal details.',
    'auth/email-already-in-use': 'That email already has an account. Try signing in.',
    'auth/invalid-credential': 'Email or password is wrong.',
    'auth/invalid-login-credentials': 'Email or password is wrong.',
    'auth/wrong-password': 'Email or password is wrong.',
    'auth/user-not-found': 'Email or password is wrong.',
    'auth/weak-password': 'Password must be at least 6 characters.',
    'auth/too-many-requests': 'Too many tries. Please wait a few minutes.',
    'auth/popup-closed-by-user': 'Google sign-in was closed.',
    'auth/popup-blocked': 'Your browser blocked the Google pop-up. Allow pop-ups and try again.',
    'auth/operation-not-allowed': 'This sign-in method is not switched on yet in Firebase.',
    'auth/unauthorized-domain': 'This site is not yet allowed for Google sign-in (Firebase > Authentication > Settings > Authorized domains).',
    'auth/requires-recent-login': 'Please sign out, sign in again, then retry.',
    'unavailable': 'You look offline. Try again when connected.',
    'failed-precondition': 'The database index is still building. Try again in a few minutes.'
  };
  return map[code] || ((e && e.message) ? e.message.replace('Firebase: ', '') : 'Something went wrong.');
}

/* ---------- accounts ---------- */
const userRef = uid => doc(db, 'users', uid);
const verifyLink = () => ({ url: location.origin + location.pathname });

async function fbEnsureProfile(user, profile) {
  const ref = userRef(user.uid);
  const snap = await getDoc(ref);
  if (snap.exists()) return snap.data();
  const base = (user.email || 'user').split('@')[0].replace(/[^A-Za-z0-9_.]/g, '').slice(0, 24);
  const data = {
    username: (profile && profile.username) || (base.length >= 3 ? base : 'user_' + user.uid.slice(0, 6)),
    phone: (profile && profile.phone) || '',
    city: spgCleanCity(profile && profile.city),
    photo: (profile && profile.photo) || '',
    createdAt: serverTimestamp()
  };
  await setDoc(ref, data);
  return data;
}
async function fbSignUp(email, password, profile) {
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  try { await sendEmailVerification(cred.user, verifyLink()); } catch (e) {}
  await fbEnsureProfile(cred.user, profile);
  return cred.user;
}
async function fbSignIn(email, password) {
  const cred = await signInWithEmailAndPassword(auth, email, password);
  await fbEnsureProfile(cred.user);
  return cred.user;
}
async function fbGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  await fbEnsureProfile(cred.user);
  return cred.user;
}
const fbLogout = () => signOut(auth);
const fbReset = email => sendPasswordResetEmail(auth, email);
async function fbResendVerify() { if (auth.currentUser) return sendEmailVerification(auth.currentUser, verifyLink()); }
async function fbReloadUser() { if (auth.currentUser) { await auth.currentUser.reload(); await auth.currentUser.getIdToken(true); } return auth.currentUser; }
async function fbGetProfile() { const u = auth.currentUser; if (!u) return null; const s = await getDoc(userRef(u.uid)); return s.exists() ? s.data() : null; }
async function fbUpdateProfile(fields) {
  const u = auth.currentUser; if (!u) throw spgErr('spg/signin', 'Sign in first.');
  const clean = {};
  if ('username' in fields) clean.username = String(fields.username).trim();
  if ('city' in fields) clean.city = spgCleanCity(fields.city);
  if ('phone' in fields) clean.phone = String(fields.phone).replace(/[\s-]/g, '');
  if ('photo' in fields) clean.photo = fields.photo || '';
  return updateDoc(userRef(u.uid), clean);
}
const fbOnAuth = cb => onAuthStateChanged(auth, cb);
const fbCanReport = () => !!(auth.currentUser && auth.currentUser.emailVerified);

// Delete everything the account owns, then the account itself.
async function fbDeleteAccount() {
  const u = auth.currentUser; if (!u) return;
  const mine = await getDocs(query(collection(db, 'reports'), where('uid', '==', u.uid)));
  const batch = writeBatch(db);
  mine.forEach(d => batch.delete(d.ref));
  batch.delete(userRef(u.uid));
  await batch.commit();
  await deleteUser(u);
}

/* ---------- community reports ---------- */
function spgNeedAccount() {
  const u = auth.currentUser;
  if (!u) throw spgErr('spg/signin', 'Sign in to report.');
  if (!u.emailVerified) throw spgErr('spg/verify', 'Verify your email first.');
  return u;
}
async function fbReportScam(data) {
  const u = spgNeedAccount();
  const batch = writeBatch(db);
  batch.update(userRef(u.uid), { lastActionAt: serverTimestamp() });
  batch.set(doc(collection(db, 'reports')), {
    uid: u.uid,
    type: String((data && data.type) || 'Suspected scam').slice(0, 80),
    risk: Math.max(0, Math.min(100, Math.round(+((data && data.risk) || 0)))),
    city: spgCleanCity(data && data.city),
    message: spgRedact(data && data.message),
    createdAt: serverTimestamp()
  });
  await batch.commit();
}
async function fbMyReports() {
  const u = auth.currentUser; if (!u) return [];
  const s = await getDocs(query(collection(db, 'reports'), where('uid', '==', u.uid), orderBy('createdAt', 'desc'), limit(50)));
  return s.docs.map(d => Object.assign({ id: d.id }, d.data()));
}
const fbDeleteReport = id => deleteDoc(doc(db, 'reports', id));

// Cheap aggregate reads (a count costs ~1 read per 1000 docs) - no full collection scans.
async function fbStats() {
  const reports = collection(db, 'reports'), numbers = collection(db, 'numbers');
  const day = Timestamp.fromMillis(Date.now() - 864e5);
  const week = Timestamp.fromMillis(Date.now() - 7 * 864e5);
  const cnt = q => getCountFromServer(q).then(s => s.data().count).catch(e => { console.warn('[SafePay] count', e.code || e); return 0; });
  const [total, today, numbersTotal, known] = await Promise.all([
    cnt(reports), cnt(query(reports, where('createdAt', '>=', day))),
    cnt(numbers), cnt(query(numbers, where('count', '>=', SPG_KNOWN_AT)))
  ]);
  const perCity = {}, perCityToday = {};
  await Promise.all(SPG_CITIES.map(async c => {
    perCity[c] = await cnt(query(reports, where('city', '==', c), where('createdAt', '>=', week)));
    perCityToday[c] = await cnt(query(reports, where('city', '==', c), where('createdAt', '>=', day)));
  }));
  const citiesToday = Object.keys(perCityToday).filter(c => c !== 'other' && perCityToday[c] > 0).length;
  return { total, today, numbers: numbersTotal, known, perCity, citiesToday };
}

/* ---------- scam-number blocklist ---------- */
async function fbCheckNumber(raw) {
  const norm = spgNormNumber(raw); if (norm.length < 3) return null;
  const s = await getDoc(doc(db, 'numbers', await spgHash(norm)));
  return s.exists() ? s.data() : { count: 0 };
}
async function fbReportNumber(raw, reason) {
  const u = spgNeedAccount();
  const norm = spgNormNumber(raw);
  if (norm.length < 3 || norm.length > 15) throw spgErr('spg/invalid', 'Enter a valid number or sender ID.');
  const h = await spgHash(norm);
  const ref = doc(db, 'numbers', h), mark = doc(db, 'numbers', h, 'reporters', u.uid);
  if ((await getDoc(mark)).exists()) throw spgErr('spg/dup', 'You already reported this number.');
  const snap = await getDoc(ref);
  const batch = writeBatch(db);
  batch.update(userRef(u.uid), { lastActionAt: serverTimestamp() });
  if (snap.exists()) batch.update(ref, { count: increment(1), updatedAt: serverTimestamp() });
  else batch.set(ref, { masked: spgMask(norm), reason: SPG_REASONS[reason] ? reason : 'other', count: 1, firstAt: serverTimestamp(), updatedAt: serverTimestamp() });
  batch.set(mark, { at: serverTimestamp() });
  await batch.commit();
  return { masked: spgMask(norm), count: (snap.exists() ? snap.data().count : 0) + 1 };
}
// Polls instead of a realtime listener, so it works whether or not realtime is enabled on the database.
function fbListenNumbers(cb) {
  const q = query(collection(db, 'numbers'), orderBy('updatedAt', 'desc'), limit(12));
  const load = () => getDocs(q).then(s => cb(s.docs.map(d => d.data()))).catch(() => cb([]));
  load();
  const t = setInterval(() => { if (!document.hidden) load(); }, 30000);
  return () => clearInterval(t);
}

window.SafePayBackend = {
  ready: () => true,
  cities: SPG_CITIES, reasons: SPG_REASONS, knownAt: SPG_KNOWN_AT, cooldown: SPG_COOLDOWN_S,
  signUp: fbSignUp, signIn: fbSignIn, google: fbGoogle, logout: fbLogout, reset: fbReset,
  resendVerify: fbResendVerify, reloadUser: fbReloadUser, onAuth: fbOnAuth, canReport: fbCanReport,
  getProfile: fbGetProfile, updateProfile: fbUpdateProfile, deleteAccount: fbDeleteAccount,
  reportScam: fbReportScam, myReports: fbMyReports, deleteReport: fbDeleteReport, stats: fbStats,
  checkNumber: fbCheckNumber, reportNumber: fbReportNumber, listenNumbers: fbListenNumbers,
  redact: spgRedact, niceError: spgNiceError, currentUser: () => auth.currentUser
};
console.log('[SafePay] Firebase connected.');
window.dispatchEvent(new Event('spg-backend-ready'));
