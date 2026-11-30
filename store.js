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
  connectFirestoreEmulator
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore-lite.js";

import {
  getAuth,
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
let userReady = null;

// 最初に1回呼ぶ（ログイン状態が分かるまで待つ）
// 公開された記事の読み込みは、ログイン状態の確認と同時に始められる
export function init() {
  const app = initializeApp(firebaseConfig);

  // 値が undefined の項目があっても保存できるようにする
  db = initializeFirestore(app, { ignoreUndefinedProperties: true });
  auth = getAuth(app);

  // 動作テスト用（firebase-config.js に useEmulator: true があるときだけ）
  if (firebaseConfig.useEmulator) {
    connectFirestoreEmulator(db, "127.0.0.1", 8080);
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  }

  userReady = new Promise(resolve => {
    const stop = onAuthStateChanged(auth, current => {
      stop();
      user = current;
      resolve(current);
    });
  });

  return userReady;
}

// 今ログインしている人（いなければ null）
export function currentUser() {
  return user;
}

// Googleアカウントでログイン
export async function signIn() {
  const provider = new GoogleAuthProvider();

  try {
    const result = await signInWithPopup(auth, provider);
    user = result.user;
  } catch (error) {
    // ポップアップが開けない環境では、ページを移動してログインする
    if (
      error.code === "auth/popup-blocked" ||
      error.code === "auth/operation-not-supported-in-this-environment"
    ) {
      await signInWithRedirect(auth, provider);
      return;
    }

    throw error;
  }
}

export async function signOut() {
  await firebaseSignOut(auth);
  user = null;
}

// 記事を全部読み込む（公開された記事＋自分の下書き）
// 公開された記事の読み込みと、ログイン状態の確認・下書きの読み込みを同時に進める
export async function fetchArticles() {
  const toList = snapshot =>
    snapshot.docs.map(item => ({ ...item.data(), id: item.id }));

  const publishedPromise = getDocs(
    query(collection(db, ARTICLES), where("draft", "==", false))
  ).then(toList);

  const draftsPromise = userReady.then(current => {
    if (!current) return [];

    return getDocs(
      query(collection(db, ARTICLES), where("ownerId", "==", current.uid))
    ).then(snapshot => toList(snapshot).filter(article => article.draft));
  });

  const [published, drafts] = await Promise.all([publishedPromise, draftsPromise]);
  return [...published, ...drafts];
}

// 保存用に id を取り除く（id は保存場所の名前として別に持つ）
function toDocumentData(article) {
  const { id, ...data } = article;
  return data;
}

// 新しい記事を保存して、その id を返す
export async function createArticle(article) {
  const reference = await addDoc(collection(db, ARTICLES), {
    ...toDocumentData(article),
    ownerId: user.uid
  });

  return reference.id;
}

// 記事を上書き保存する
export async function updateArticle(article) {
  await setDoc(doc(db, ARTICLES, article.id), toDocumentData(article));
}

// 複数の記事をまとめて上書き保存する（タイトル変更でリンクを直すとき）
export async function updateArticles(list) {
  for (let start = 0; start < list.length; start += 400) {
    const batch = writeBatch(db);

    list.slice(start, start + 400).forEach(article => {
      batch.set(doc(db, ARTICLES, article.id), toDocumentData(article));
    });

    await batch.commit();
  }
}

export async function deleteArticle(id) {
  await deleteDoc(doc(db, ARTICLES, id));
}

// 画像を保存して、その id を返す
export async function uploadImage(dataUrl) {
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
