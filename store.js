// ==============================
// 記事の保存先（Firebase）とのやりとり
// script.js からはこのファイルの関数だけを使います。
// ==============================

import { firebaseConfig } from "./firebase-config.js";

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";

// 記事の読み書きには、軽量版（lite）の Firestore を使う（読み込みが約4分の1）
import {
  initializeFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  addDoc,
  setDoc,
  deleteDoc,
  query,
  where,
  writeBatch,
  deleteField,
  connectFirestoreEmulator
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore-lite.js";

import {
  initializeAuth,
  indexedDBLocalPersistence,
  browserLocalPersistence,
  browserPopupRedirectResolver,
  getRedirectResult,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  connectAuthEmulator
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

// 記事と画像を保存する場所の名前
const ARTICLES = "articles";
const IMAGES = "images";

// firebase-config.js に設定が貼り付けられているか
export const isConfigured = Boolean(
  firebaseConfig && firebaseConfig.apiKey && firebaseConfig.projectId
);

let db = null;
let auth = null;
let user = null;
let userReady = null;  // 表示に使うログイン状態（スマホに覚えておいたもの）
let authReady = null;  // Firebase が確かめたログイン状態

// 前回のログイン状態をスマホに覚えておく
// （起動のたびに Google に確認が終わるのを待たずに、すぐ表示するため）
const LAST_USER_KEY = "yatsuraWikiLastUser";

function readLastUser() {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_USER_KEY) || "null");
    return saved && saved.uid ? saved : null;
  } catch (error) {
    return null;
  }
}

function rememberUser(current) {
  try {
    if (current) {
      localStorage.setItem(
        LAST_USER_KEY,
        JSON.stringify({ uid: current.uid, displayName: current.displayName || "" })
      );
    } else {
      localStorage.removeItem(LAST_USER_KEY);
    }
  } catch (error) {
    // 覚えておけなくても、確認を待つだけなので困らない
  }
}

// 最初に1回呼ぶ（ログイン状態が分かるまで待つ）
// 公開された記事の読み込みは、ログイン状態の確認と同時に始められる
export function init() {
  const app = initializeApp(firebaseConfig);

  // 値が undefined の項目があっても保存できるようにする
  db = initializeFirestore(app, { ignoreUndefinedProperties: true });
  // ログイン状態はスマホに保存してあるものを読むだけにする
  // （Google のログイン画面の準備は、ログインするときまで読み込まない。
  //   スマホでは起動のたびにこの準備を待っていて、表示が遅くなっていたため）
  auth = initializeAuth(app, {
    persistence: [indexedDBLocalPersistence, browserLocalPersistence]
  });

  // 動作テスト用（firebase-config.js に useEmulator: true があるときだけ）
  if (firebaseConfig.useEmulator) {
    connectFirestoreEmulator(db, "127.0.0.1", 8080);
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  }

  const cameFromRedirect = takeRedirectFlag();

  authReady = (async () => {
    // ページを移動してログインしてきたときだけ、その結果を受け取る
    if (cameFromRedirect) {
      try {
        await getRedirectResult(auth, browserPopupRedirectResolver);
      } catch (error) {
        // ログインできなかった場合は、ログインしていない状態で表示する
      }
    }

    return new Promise(resolve => {
      const stop = onAuthStateChanged(auth, current => {
        stop();
        resolve(current);
      });
    });
  })();

  const lastUser = cameFromRedirect ? null : readLastUser();

  // Firebase の確認が終わったら、覚えておいたログイン状態と比べる
  authReady.then(current => {
    const shown = user;
    user = current;
    rememberUser(current);

    // 覚えておいた状態で表示していて、実際と違っていたら（別の場所でログアウトしたなど）、
    // 正しい状態で表示し直す
    if (lastUser && (!current || current.uid !== lastUser.uid) && shown) {
      location.reload();
    }
  });

  if (lastUser) {
    // 前回ログインしていたなら、確認を待たずにその状態ですぐ表示する
    user = lastUser;
    userReady = Promise.resolve(lastUser);
  } else {
    userReady = authReady;
  }

  return userReady;
}

const REDIRECT_FLAG = "yatsuraWikiRedirectLogin";

function takeRedirectFlag() {
  try {
    const flag = sessionStorage.getItem(REDIRECT_FLAG);
    sessionStorage.removeItem(REDIRECT_FLAG);
    return flag === "1";
  } catch (error) {
    return false;
  }
}

// 今ログインしている人（いなければ null）
export function currentUser() {
  return user;
}

// Googleアカウントでログイン
export async function signIn() {
  const provider = new GoogleAuthProvider();

  try {
    const result = await signInWithPopup(auth, provider, browserPopupRedirectResolver);
    user = result.user;
    rememberUser(result.user);
  } catch (error) {
    // ポップアップが開けない環境では、ページを移動してログインする
    if (
      error.code === "auth/popup-blocked" ||
      error.code === "auth/operation-not-supported-in-this-environment"
    ) {
      try {
        sessionStorage.setItem(REDIRECT_FLAG, "1");
      } catch (flagError) {
        // 何もしない
      }
      await signInWithRedirect(auth, provider, browserPopupRedirectResolver);
      return;
    }

    throw error;
  }
}

export async function signOut() {
  await firebaseSignOut(auth);
  user = null;
  rememberUser(null);

  // スマホに保存してある下書きを消す
  const cache = await readArticleCache();

  if (cache && cache.drafts) {
    cache.drafts = null;
    await writeArticleCache(cache);
  }
}

// ==============================
// 記事の読み込み（記事が増えても速くするしくみ）
// ・一度読み込んだ公開記事は、スマホ（ブラウザ）に保存しておく
// ・Firebase に小さな「記事の目次」（meta/index：記事の id → 更新番号）を置き、
//   目次と比べて、変わった記事だけを読み込む
// ・30秒以内に確認したばかりなら、確認もしないで保存してある記事を使う
// ==============================

const META = "meta";
const INDEX_ID = "index";
const ARTICLE_CACHE_NAME = "yatsura-wiki-articles-v1";
const DIRTY_KEY = "yatsuraWikiArticlesChangedAt";
const RECHECK_MS = 30 * 1000;               // この時間以内なら確認を省く
const MAX_STALE_MS = 7 * 24 * 60 * 60 * 1000; // 1週間以上たっていたら、確認してから表示する
const FULL_REFRESH_MS = 3 * 60 * 60 * 1000;  // 3時間に1回は全部読み直す（念のため。後ろで行う）
const MAX_SINGLE_FETCH = 15;                 // 変わった記事がこれより多ければまとめて読み直す

function indexRef() {
  return doc(db, META, INDEX_ID);
}

// 記事の「更新番号」（保存するたびに変わる）
function revOf(article) {
  return article.rev || article.updatedAt || 1;
}

function newRev() {
  return Date.now() * 1000 + Math.floor(Math.random() * 1000);
}

function articleCacheKey() {
  return location.origin + "/__yatsura-articles__";
}

async function readArticleCache() {
  try {
    if (!("caches" in window)) return null;
    const cache = await caches.open(ARTICLE_CACHE_NAME);
    const saved = await cache.match(articleCacheKey());
    return saved ? await saved.json() : null;
  } catch (error) {
    return null;
  }
}

async function writeArticleCache(data) {
  try {
    if (!("caches" in window)) return false;
    const cache = await caches.open(ARTICLE_CACHE_NAME);
    await cache.put(
      articleCacheKey(),
      new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } })
    );
    return true;
  } catch (error) {
    // 保存できなくても、毎回読み込むだけなので困らない
    return false;
  }
}

// 記事を保存・削除したことを記録する（次にページを開いたとき、必ず確認するため）
export function markArticlesChanged() {
  try {
    localStorage.setItem(DIRTY_KEY, String(Date.now()));
  } catch (error) {
    // 何もしない
  }
}

function changedAt() {
  try {
    return Number(localStorage.getItem(DIRTY_KEY) || 0);
  } catch (error) {
    return 0;
  }
}

function snapshotToMap(snapshot) {
  const items = {};
  snapshot.docs.forEach(item => {
    items[item.id] = { ...item.data(), id: item.id };
  });
  return items;
}

async function fetchAllPublished() {
  return snapshotToMap(
    await getDocs(query(collection(db, ARTICLES), where("draft", "==", false)))
  );
}

// 目次を読む（まだ無いとき・ルールがまだのときは null）
// complete：全部の記事が載っていると確認できた目次かどうか
async function readIndexDoc() {
  try {
    const snapshot = await getDoc(indexRef());
    if (!snapshot.exists()) return null;
    const data = snapshot.data();
    return { items: data.items || {}, complete: data.complete === true };
  } catch (error) {
    return null;
  }
}

// 目次を、実際の記事（全部読み込んだもの）に合わせて直す
// ログインしている人が開いたときだけ。直し終わったら「全部載っている」印を付ける
async function repairIndex(items, indexDoc) {
  const current = await userReady;
  if (!current) return;

  const index = indexDoc ? indexDoc.items : {};
  const patch = {};
  let changed = !indexDoc || !indexDoc.complete;

  Object.values(items).forEach(article => {
    if (index[article.id] !== revOf(article)) {
      patch[article.id] = revOf(article);
      changed = true;
    }
  });

  Object.keys(index).forEach(id => {
    if (!items[id]) {
      patch[id] = deleteField();
      changed = true;
    }
  });

  if (!changed) return;

  try {
    await setDoc(indexRef(), { items: patch, complete: true }, { merge: true });
  } catch (error) {
    // ルールがまだのときは直せないが、記事の表示には困らない
  }
}

// 公開された記事を、Firebase と照らし合わせて最新にする
async function syncPublished(cache) {
  const now = Date.now();
  const hasCache = Object.keys(cache.items).length > 0;

  // 「全部載っている」印のある目次だけを使う（一部しか載っていない目次だと記事が消えて見えるため）
  const indexDoc = hasCache && now - cache.fullAt < FULL_REFRESH_MS ? await readIndexDoc() : null;
  const index = indexDoc && indexDoc.complete ? indexDoc.items : null;
  let items;

  if (index) {
    // 目次と比べて、変わった記事・新しい記事だけを読み込む
    const changedIds = Object.keys(index).filter(
      id => !cache.items[id] || revOf(cache.items[id]) !== index[id]
    );

    // 保存してあるのに目次に載っていない記事（古い版で保存された記事など）も確かめる
    const missingIds = Object.keys(cache.items).filter(id => !(id in index));

    if (changedIds.length + missingIds.length > MAX_SINGLE_FETCH) {
      items = await fetchAllPublished();
      cache.fullAt = now;
      await repairIndex(items, indexDoc);
    } else {
      items = {};

      Object.keys(index).forEach(id => {
        if (cache.items[id] && !changedIds.includes(id)) items[id] = cache.items[id];
      });

      const fetched = await Promise.all(
        [...changedIds, ...missingIds].map(id =>
          getDoc(doc(db, ARTICLES, id))
            .then(snapshot => (snapshot.exists() ? { ...snapshot.data(), id: snapshot.id } : null))
            .catch(() => null)
        )
      );

      fetched.forEach(article => {
        if (article && !article.draft) items[article.id] = article;
      });

      // 目次に載っていなかった記事が本当にあったら、目次に足す
      if (missingIds.some(id => items[id])) {
        await repairIndex(items, indexDoc);
      }
    }
  } else {
    // 初めて開いたとき・目次がまだ無いとき・12時間たったときは全部読み込む
    items = await fetchAllPublished();
    cache.fullAt = now;

    // 目次を直し終わってから次へ進む（途中で画面を切り替えて中断しないように）
    await repairIndex(items, indexDoc && !indexDoc.complete ? indexDoc : await readIndexDoc());
  }

  return items;
}

// 自分の下書きだけを読み込む（公開した記事まで読み込まないように）
async function fetchDrafts(uid) {
  const snapshot = await getDocs(
    query(
      collection(db, ARTICLES),
      where("ownerId", "==", uid),
      where("draft", "==", true)
    )
  );

  return Object.values(snapshotToMap(snapshot));
}

// 後ろでの確認で記事が変わっていたときに呼ぶ関数
const updateListeners = [];

export function onArticlesUpdated(callback) {
  updateListeners.push(callback);
}

// 記事の一覧の「中身の目印」（どの記事が、どの更新番号か）
function listSignature(list) {
  return list
    .map(article => article.id + ":" + revOf(article) + ":" + (article.draft ? "d" : "p"))
    .sort()
    .join("|");
}

// Firebase と照らし合わせて、スマホに保存してある記事を最新にする
async function refreshArticles(cache, uid) {
  // 照らし合わせを始めた時刻を記録する（途中で自分が保存した場合に、次で必ず確認するため）
  const startedAt = Date.now();

  const [items, drafts] = await Promise.all([
    syncPublished(cache),
    uid ? fetchDrafts(uid) : Promise.resolve([])
  ]);

  cache.items = items;
  cache.checkedAt = startedAt;
  if (uid) cache.drafts = { uid, items: drafts };

  // 確認している間に自分で保存・削除していたら、古い内容で上書きしない
  const latest = await readArticleCache();

  if (!latest || (latest.ownWriteAt || 0) < startedAt) {
    cache.ownWriteAt = latest ? latest.ownWriteAt : 0;
    await writeArticleCache(cache);
  }

  return [...Object.values(items), ...drafts];
}

// 記事を全部読み込む（公開された記事＋自分の下書き）
// ・スマホに保存してある記事があれば、それですぐ表示する
//   （Firebase との照らし合わせは後ろで行い、次のページから反映される）
// ・自分で保存・削除したあとや、初めて開いたときは、照らし合わせてから表示する
export async function fetchArticles() {
  const now = Date.now();
  const cache = (await readArticleCache()) || { items: {}, fullAt: 0, checkedAt: 0, drafts: null };
  const current = await userReady;
  const uid = current ? current.uid : null;

  const hasCache = Object.keys(cache.items).length > 0;
  const changed = changedAt();
  const dirty = changed > 0 && changed >= cache.checkedAt;
  const notTooOld = now - cache.checkedAt < MAX_STALE_MS;
  const draftsKnown = !uid || (cache.drafts && cache.drafts.uid === uid);

  if (hasCache && !dirty && notTooOld && draftsKnown) {
    const shown = [...Object.values(cache.items), ...(uid ? cache.drafts.items : [])];

    if (now - cache.checkedAt >= RECHECK_MS) {
      const before = listSignature(shown);

      refreshArticles(cache, uid)
        .then(latest => {
          if (listSignature(latest) !== before) {
            updateListeners.forEach(callback => callback());
          }
        })
        .catch(() => {});
    }

    return shown;
  }

  return refreshArticles(cache, uid);
}

// タイトルで公開記事を1つ探す（目次にまだ載っていない記事を開いたときのため）
export async function findPublishedArticle(title) {
  const snapshot = await getDocs(
    query(collection(db, ARTICLES), where("title", "==", title), where("draft", "==", false))
  );

  if (snapshot.empty) return null;
  const found = snapshot.docs[0];
  return { ...found.data(), id: found.id };
}

// 保存用に id を取り除く（id は保存場所の名前として別に持つ）
function toDocumentData(article) {
  const { id, ...data } = article;
  return data;
}

// 自分で保存・削除した記事を、スマホに保存してある記事にもすぐ反映する
async function applyToCache(saved, deletedIds = []) {
  const cache = await readArticleCache();

  // スマホに保存した記事が無いときは、次に開いたときに必ず確認する
  if (!cache) {
    markArticlesChanged();
    return;
  }

  const uid = user ? user.uid : null;
  const drafts = cache.drafts && cache.drafts.uid === uid ? cache.drafts.items : null;
  const removeDraft = id => {
    if (drafts) cache.drafts.items = cache.drafts.items.filter(item => item.id !== id);
  };

  saved.forEach(article => {
    if (article.draft) {
      delete cache.items[article.id];
      removeDraft(article.id);
      if (cache.drafts && cache.drafts.uid === uid) cache.drafts.items.push(article);
    } else {
      cache.items[article.id] = article;
      removeDraft(article.id);
    }
  });

  deletedIds.forEach(id => {
    delete cache.items[id];
    removeDraft(id);
  });

  cache.ownWriteAt = Date.now();

  if (!(await writeArticleCache(cache))) {
    markArticlesChanged();
  }
}

// 記事の書き込みと目次の書き換えを、まとめて1回で行う
// （目次のルールがまだ追加されていないときは、記事だけ保存する）
async function commitWithIndex(writeArticles, indexPatch) {
  await authReady;

  const batch = writeBatch(db);
  writeArticles(batch);

  if (indexPatch && Object.keys(indexPatch).length > 0) {
    batch.set(indexRef(), { items: indexPatch }, { merge: true });
  }

  try {
    await batch.commit();
  } catch (error) {
    if (!indexPatch || error.code !== "permission-denied") throw error;

    const retry = writeBatch(db);
    writeArticles(retry);
    await retry.commit();
  }
}

// 新しい記事を保存して、その id を返す
export async function createArticle(article) {
  await authReady;
  const reference = doc(collection(db, ARTICLES));
  const rev = newRev();

  const data = { ...toDocumentData(article), ownerId: user.uid, rev };

  await commitWithIndex(
    batch => batch.set(reference, data),
    article.draft ? null : { [reference.id]: rev }
  );

  await applyToCache([{ ...data, id: reference.id }]);
  return reference.id;
}

// 記事を上書き保存する
export async function updateArticle(article) {
  const rev = newRev();
  const data = { ...toDocumentData(article), rev };

  await commitWithIndex(
    batch => batch.set(doc(db, ARTICLES, article.id), data),
    { [article.id]: article.draft ? deleteField() : rev }
  );

  await applyToCache([{ ...data, id: article.id }]);
}

// 複数の記事をまとめて上書き保存する（タイトル変更でリンクを直すとき）
export async function updateArticles(list) {
  for (let start = 0; start < list.length; start += 300) {
    const part = list.slice(start, start + 300).map(article => ({ article, rev: newRev() }));
    const patch = {};

    part.forEach(({ article, rev }) => {
      if (!article.draft) patch[article.id] = rev;
    });

    await commitWithIndex(batch => {
      part.forEach(({ article, rev }) => {
        batch.set(doc(db, ARTICLES, article.id), { ...toDocumentData(article), rev });
      });
    }, patch);

    await applyToCache(part.map(({ article, rev }) => ({ ...article, rev })));
  }
}

export async function deleteArticle(id) {
  await commitWithIndex(
    batch => batch.delete(doc(db, ARTICLES, id)),
    { [id]: deleteField() }
  );

  await applyToCache([], [id]);
}

// 画像を保存して、その id を返す
export async function uploadImage(dataUrl) {
  await authReady;
  const reference = await addDoc(collection(db, IMAGES), {
    data: dataUrl,
    ownerId: user.uid,
    createdAt: Date.now()
  });

  imageCache.set(reference.id, Promise.resolve(dataUrl));
  saveImageLocally(reference.id, dataUrl);
  return reference.id;
}

// 画像を読み込む
// ・同じページの中では1回だけ読み込む
// ・一度読み込んだ画像はスマホ（ブラウザ）に保存して、次からはそこから出す
//   （画像は一度保存したら書き換えないので、古い画像が出ることはない）
const imageCache = new Map();
const IMAGE_CACHE_NAME = "yatsura-wiki-images-v1";

function imageCacheKey(id) {
  return location.origin + "/__yatsura-image__/" + encodeURIComponent(id);
}

async function readSavedImage(id) {
  try {
    if (!("caches" in window)) return "";
    const cache = await caches.open(IMAGE_CACHE_NAME);
    const saved = await cache.match(imageCacheKey(id));
    return saved ? await saved.text() : "";
  } catch (error) {
    return "";
  }
}

async function saveImageLocally(id, data) {
  try {
    if (!data || !("caches" in window)) return;
    const cache = await caches.open(IMAGE_CACHE_NAME);
    await cache.put(imageCacheKey(id), new Response(data));
  } catch (error) {
    // 保存できなくても表示には困らない
  }
}

export function getImage(id) {
  if (!imageCache.has(id)) {
    imageCache.set(id, (async () => {
      const saved = await readSavedImage(id);
      if (saved) return saved;

      try {
        const snapshot = await getDoc(doc(db, IMAGES, id));
        const data = snapshot.exists() ? snapshot.data().data : "";
        saveImageLocally(id, data);
        return data;
      } catch (error) {
        return "";
      }
    })());
  }

  return imageCache.get(id);
}

// 使わなくなった画像を消す
export async function deleteImages(ids) {
  for (let start = 0; start < ids.length; start += 400) {
    const batch = writeBatch(db);

    ids.slice(start, start + 400).forEach(id => {
      batch.delete(doc(db, IMAGES, id));
    });

    await batch.commit();
  }
}
