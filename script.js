// ==============================
// 奴らWiki スクリプト
// すべてのページで読み込まれ、
// ページの中にある要素に応じて必要な処理だけが動きます。
// 記事は Firebase（store.js）に保存します。
// ==============================

import * as store from "./store.js";


// ==============================
// 共通の設定
// ==============================

// 以前このブラウザの中に記事を保存していた場所（Firebase への移行用）
const STORAGE_KEY = "yatsuraWikiArticles";

// あらかじめ用意した記事（今は無し）
const articles = {};

// 分類の一覧
// ここを書き換えると、作成画面・トップページ・分類ページすべてに反映されます
const CATEGORIES = [
  "世界・惑星",
  "人物",
  "組織",
  "地理",
  "歴史・事件",
  "生物",
  "能力・技",
  "用語",
  "その他"
];

// 「最近更新された記事」に表示する数（トップページ・検索画面）
const RECENT_ARTICLE_LIMIT = 5;

// 画像の説明欄に最初から入っている文字
const DEFAULT_CAPTION = "画像の説明（必要なら入力）";


// ==============================
// 共通の便利な関数
// ==============================

// ページを開いたときに Firebase から読み込んだ記事
let articleCache = [];

// 読み込んだ記事をすべて返す
function loadArticles() {
  return articleCache;
}

// 保存した画像（data-image-id）を読み込んで表示する
// 画面に近づいた画像だけ読み込む（閉じている見出しの中の画像は、開くまで読み込まない）
function showStoredImage(image) {
  if (!image.dataset.imageId) return;

  store.getImage(image.dataset.imageId).then(src => {
    if (src) image.src = src;
  });
}

const imageObserver = "IntersectionObserver" in window
  ? new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        imageObserver.unobserve(entry.target);
        showStoredImage(entry.target);
      });
    }, { rootMargin: "600px 0px" })
  : null;

function loadImagesIn(root) {
  root.querySelectorAll("img[data-image-id]").forEach(image => {
    if (image.getAttribute("src")) return;

    if (imageObserver) {
      imageObserver.observe(image);
    } else {
      showStoredImage(image);
    }
  });
}

// 記事が使っている画像の id をすべて集める
function collectImageIds(article) {
  const ids = new Set();
  const htmlList = [article.introHtml, ...(article.sections || []).map(section => section.html)];

  htmlList.forEach(html => {
    for (const match of String(html || "").matchAll(/data-image-id="([^"]+)"/g)) {
      ids.add(match[1]);
    }
  });

  if (article.mainImageId) ids.add(article.mainImageId);
  return ids;
}

// 画像の容量が大きすぎる場合は小さくする（1枚 約900KB まで）
const MAX_IMAGE_DATA_LENGTH = 900000;

function fitImageDataUrl(dataUrl) {
  if (dataUrl.length <= MAX_IMAGE_DATA_LENGTH) {
    return Promise.resolve(dataUrl);
  }

  return new Promise((resolve, reject) => {
    const image = new Image();

    image.onerror = () => reject(new Error("画像を読み込めませんでした。"));

    image.onload = () => {
      for (const maxSize of [1280, 1000, 800, 600]) {
        const scale = Math.min(1, maxSize / Math.max(image.width, image.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(image.width * scale);
        canvas.height = Math.round(image.height * scale);

        const context = canvas.getContext("2d");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);

        const result = canvas.toDataURL("image/jpeg", 0.8);

        if (result.length <= MAX_IMAGE_DATA_LENGTH) {
          resolve(result);
          return;
        }
      }

      reject(new Error("画像が大きすぎます。別の画像を選んでください。"));
    };

    image.src = dataUrl;
  });
}

// ページの上にお知らせを出す
function showNotice(text, isError) {
  const main = document.querySelector("main") || document.body;
  const notice = document.createElement("div");
  notice.className = isError ? "site-notice error" : "site-notice";
  notice.textContent = text;
  main.prepend(notice);
  return notice;
}

// ログインしていなければログインをすすめる（ログイン済みなら true）
async function requireLogin(message) {
  if (store.currentUser()) return true;

  if (confirm(message + "\nGoogleアカウントでログインしますか？")) {
    await signInAndReload();
  }

  return false;
}

async function signInAndReload() {
  try {
    await store.signIn();
    location.reload();
  } catch (error) {
    if (
      error.code !== "auth/popup-closed-by-user" &&
      error.code !== "auth/cancelled-popup-request"
    ) {
      alert("ログインできませんでした：" + error.message);
    }
  }
}

// ヘッダーにログイン／ログアウトのボタンを付ける
function renderLoginButton() {
  const headerTop = document.querySelector(".site-header-top");
  if (!headerTop) return;

  const user = store.currentUser();
  const button = document.createElement("button");
  button.type = "button";
  button.className = "login-button";
  button.textContent = user ? "ログアウト" : "ログイン";
  button.title = user
    ? (user.displayName || "Googleアカウント") + " でログイン中"
    : "Googleアカウントでログイン";

  button.addEventListener("click", async () => {
    if (!store.currentUser()) {
      await signInAndReload();
      return;
    }

    if (!confirm("ログアウトしますか？")) return;

    await store.signOut();
    location.reload();
  });

  headerTop.appendChild(button);
}

// 起動：Firebase に接続して記事を読み込む
async function startWiki() {
  if (!store.isConfigured) {
    showNotice(
      "Firebase の設定がまだです。firebase-config.js に設定を貼り付けてください。",
      true
    );
    return false;
  }

  // ログイン状態の確認と記事の読み込みを同時に進める
  let userPromise;
  let articlesPromise;

  try {
    userPromise = store.init();
    articlesPromise = store.fetchArticles();
  } catch (error) {
    showNotice("Firebase に接続できませんでした：" + error.message, true);
    return false;
  }

  const [userResult, articlesResult] = await Promise.allSettled([
    userPromise,
    articlesPromise
  ]);

  if (userResult.status === "rejected") {
    showNotice("Firebase に接続できませんでした：" + userResult.reason.message, true);
    return false;
  }

  renderLoginButton();

  if (articlesResult.status === "rejected") {
    showNotice("記事を読み込めませんでした：" + articlesResult.reason.message, true);
    return false;
  }

  articleCache = articlesResult.value;
  return true;
}

// 公開されている記事だけ（下書きを除く）
function getPublishedArticles(list = loadArticles()) {
  return list.filter(article => !article.draft);
}

// 下書きの記事だけ
function getDraftArticles(list = loadArticles()) {
  return list.filter(article => article.draft);
}

function findArticle(title, list = loadArticles()) {
  return list.find(article => article.title === title);
}

function articleUrl(title) {
  return "article.html?name=" + encodeURIComponent(title);
}

function createUrl(title) {
  return "create.html?title=" + encodeURIComponent(title);
}

function editUrl(title) {
  return "create.html?edit=" + encodeURIComponent(title);
}

function categoryUrl(category) {
  return "category.html?name=" + encodeURIComponent(category);
}

// 記事が存在するか（下書きも「存在する」扱い）
let titleSetCache = null;

function articleExists(title) {
  if (Object.prototype.hasOwnProperty.call(articles, title)) {
    return true;
  }

  if (!titleSetCache) {
    titleSetCache = new Set(loadArticles().map(article => article.title));
  }

  return titleSetCache.has(title);
}

// 正規表現で使う記号を無効にする
function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// 日付を「2026/11/30」の形にする
function formatDate(time) {
  if (!time) return "";
  return new Date(time).toLocaleDateString("ja-JP");
}

// 記事の最終更新日時（古い記事には日時がないので 0）
function getUpdatedTime(article) {
  return article.updatedAt || article.createdAt || 0;
}


// ==============================
// Wikiリンク
// [[神奥星]] と書くとリンクになる
// [[神奥星|あの星]] と書くと「あの星」という文字でリンクになる
// ==============================

const WIKI_LINK_PATTERN = /\[\[([^\[\]]+?)\]\]/g;

// [[記事名|表示名]] を { title, label } に分ける
function parseWikiLink(inner) {
  const parts = inner.split("|");
  const title = parts[0].trim();
  const label = parts.slice(1).join("|").trim() || title;
  return { title, label };
}

// リンク1つ分の <a> を作る
function createWikiLinkElement(title, label) {
  const link = document.createElement("a");
  link.textContent = label;

  if (articleExists(title)) {
    link.href = articleUrl(title);
  } else {
    // まだない記事は赤いリンクにして、押すと作成画面を開く
    link.href = createUrl(title);
    link.className = "missing-link";
    link.title = "「" + title + "」はまだ作成されていません";
  }

  return link;
}

// 文字列を「文字とリンクの集まり」に変換する
function createWikiLinkFragment(text) {
  const fragment = document.createDocumentFragment();
  const source = String(text || "");
  let lastIndex = 0;

  for (const match of source.matchAll(WIKI_LINK_PATTERN)) {
    if (match.index > lastIndex) {
      fragment.append(source.slice(lastIndex, match.index));
    }

    const { title, label } = parseWikiLink(match[1]);

    if (title) {
      fragment.append(createWikiLinkElement(title, label));
    } else {
      fragment.append(match[0]);
    }

    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < source.length) {
    fragment.append(source.slice(lastIndex));
  }

  return fragment;
}

// 本文の中の「かたまり」（画像と情報テンプレートの表）
const BLOCK_SELECTOR = "figure, .wiki-infobox";

// 画像などで [[ ]] の途中が分断されている場合、
// 画像を ]] の後ろに移して、リンクの文字を1つにつなぐ
// 例：「[[おと」＋画像＋「こ]]」 → 「[[おとこ]]」＋画像
function joinWikiLinksSplitByImages(root) {
  // となり合った文字をまとめる
  root.normalize();

  root.querySelectorAll(BLOCK_SELECTOR).forEach(block => {
    // 画像や表が2つ以上続いている場合も、まとめて後ろに移す
    let next = block.nextSibling;

    while (next && next.nodeType === Node.ELEMENT_NODE && next.matches(BLOCK_SELECTOR)) {
      next = next.nextSibling;
    }

    const previous = block.previousSibling;

    if (!previous || previous.nodeType !== Node.TEXT_NODE) return;
    if (!next || next.nodeType !== Node.TEXT_NODE) return;

    const before = previous.textContent;

    // 前の文字が [[ で開いたまま終わっているか
    if (before.lastIndexOf("[[") <= before.lastIndexOf("]]")) return;

    const closeIndex = next.textContent.indexOf("]]");
    if (closeIndex === -1) return;

    const end = closeIndex + 2;
    previous.textContent = before + next.textContent.slice(0, end);
    next.textContent = next.textContent.slice(end);
  });

  root.normalize();
}

// 中身が空（または改行だけ）の文字の大きさの設定を取り除く
// （見えないのに大きい文字の設定だけが残って、行の間が大きく空いてしまうのを防ぐ）
function tidyFontSpans(root) {
  root.querySelectorAll("span").forEach(span => {
    if (span.textContent.replace(/\u200B/g, "").trim() !== "") return;
    if (span.querySelector("img, figure, .wiki-infobox")) return;
    span.replaceWith(...span.childNodes);
  });
}

// 要素の中の文字にある [[ ]] をすべてリンクにする
function convertWikiLinksInElement(root) {
  joinWikiLinksSplitByImages(root);

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const targets = [];

  while (walker.nextNode()) {
    const node = walker.currentNode;

    // すでにリンクの中にある文字は変換しない
    if (node.parentElement && node.parentElement.closest("a")) continue;

    if (node.textContent.includes("[[")) {
      targets.push(node);
    }
  }

  targets.forEach(node => {
    node.replaceWith(createWikiLinkFragment(node.textContent));
  });
}

// [[ ]] の記号を外した文字にする（一覧の説明文用）
function stripWikiLinks(text) {
  return String(text || "").replace(
    WIKI_LINK_PATTERN,
    (match, inner) => parseWikiLink(inner).label
  );
}

// ある記事の中に、指定したタイトルへのリンクがあるか
function createLinkPattern(title, flags) {
  return new RegExp(
    "\\[\\[\\s*" + escapeRegExp(title) + "\\s*(\\|[^\\]]*)?\\]\\]",
    flags
  );
}

function articleLinksTo(article, pattern) {
  const sources = [
    article.introHtml,
    article.intro,
    article.body,
    ...(article.infobox || []).map(item => item.value)
  ];

  (article.sections || []).forEach(section => {
    sources.push(section.html, section.text);
    (section.infobox || []).forEach(item => sources.push(item.value));
  });

  return sources.some(text => text && pattern.test(text));
}


// ==============================
// 記事の文章を取り出す（検索・一覧用）
// ==============================

function getArticleText(article) {
  const parts = [article.intro || article.body || ""];

  (article.sections || []).forEach(section => {
    parts.push(section.title || "", section.text || "");
  });

  return parts.join("\n");
}

// 一覧に表示する短い説明文
function getArticleSummary(article, maxLength = 80) {
  const source = stripWikiLinks(
    article.overview || article.intro || article.body || ""
  )
    .replace(/\s+/g, " ")
    .trim();

  return source.length > maxLength
    ? source.slice(0, maxLength) + "…"
    : source;
}

// 一覧の1行分を作る
function createArticleListItem(article, note) {
  const box = document.createElement("div");
  box.className = "search-result";

  const link = document.createElement("a");
  link.href = articleUrl(article.title);
  link.textContent = article.title;
  box.appendChild(link);

  if (article.reading) {
    const reading = document.createElement("span");
    reading.className = "reading-label";
    reading.textContent = "（" + article.reading + "）";
    box.appendChild(reading);
  }

  const meta = document.createElement("p");
  meta.className = "article-meta";
  meta.textContent = [article.category || "その他", note]
    .filter(Boolean)
    .join(" ・ ");
  box.appendChild(meta);

  const summaryText = getArticleSummary(article);

  if (summaryText) {
    const summary = document.createElement("p");
    summary.textContent = summaryText;
    box.appendChild(summary);
  }

  return box;
}

// 分類ごとの記事数
function getCategoryCounts(list) {
  const counts = new Map(CATEGORIES.map(category => [category, 0]));

  list.forEach(article => {
    const category = article.category || "その他";
    counts.set(category, (counts.get(category) || 0) + 1);
  });

  return [...counts].map(([name, count]) => ({ name, count }));
}

// 分類のリンク一覧を作る
function renderCategoryLinks(listElement, articleList) {
  listElement.innerHTML = "";

  getCategoryCounts(articleList).forEach(({ name, count }) => {
    const item = document.createElement("li");
    const link = document.createElement("a");

    link.href = categoryUrl(name);
    link.textContent = name;

    const countLabel = document.createElement("span");
    countLabel.className = "category-count";
    countLabel.textContent = "（" + count + "）";

    item.append(link, countLabel);
    listElement.appendChild(item);
  });
}


// ==============================
// 起動（記事を読み込み終わるまで、ここから下の処理は待つ）
// ==============================

// 保存のあとに「戻って、その場所を新しいページに置き換える」ように頼まれていたら、すぐ移る
// （記事のタイトルを変えたとき、古いタイトルのページに戻らないようにするため）
try {
  const goTo = sessionStorage.getItem("yatsuraWikiGoTo");
  sessionStorage.removeItem("yatsuraWikiGoTo");

  if (goTo && new URL(goTo, location.href).href !== location.href) {
    location.replace(goTo);
    await new Promise(() => {}); // 移るまでここで止める
  }
} catch (error) {
  // 何もしない
}

const wikiReady = await startWiki();


// 戻るボタンで前のページに戻ったとき、スマホに残っていた古い表示ではなく、
// 最新の記事を読み込み直して表示する
// ・記事を保存・削除したあとに戻ってきたときだけ、最新の記事を読み込み直す
// ・それ以外は、スマホに残っている前の画面（スクロール位置や開いた見出し）をそのまま出す
const pageLoadedAt = Date.now();

function markDataChanged() {
  try {
    sessionStorage.setItem("yatsuraWikiChangedAt", String(Date.now()));
  } catch (error) {
    // 何もしない
  }
}

window.addEventListener("pageshow", event => {
  if (!event.persisted) return;

  let changedAt = 0;

  try {
    changedAt = Number(sessionStorage.getItem("yatsuraWikiChangedAt") || 0);
  } catch (error) {
    // 何もしない
  }

  if (changedAt > pageLoadedAt) {
    // 読み込み直したあとも、前に見ていた状態に戻す
    try {
      sessionStorage.setItem("yatsuraWikiRestore", "1");
    } catch (error) {
      // 何もしない
    }
    location.reload();
  }
});

// 次のページで1回だけ出すお知らせ
function setNextNotice(text) {
  try {
    sessionStorage.setItem("yatsuraWikiNotice", text);
  } catch (error) {
    // 保存できなくても困らない
  }
}

function takeNextNotice() {
  try {
    const text = sessionStorage.getItem("yatsuraWikiNotice");
    sessionStorage.removeItem("yatsuraWikiNotice");
    return text;
  } catch (error) {
    return null;
  }
}

// 保存・削除のあとにページを移る
// ・移り先が「1つ前のページ」なら、戻る（編集画面が履歴に残らない）
// ・そうでなければ、今のページ（編集画面など）を履歴から消して移る
function samePage(a, b) {
  const page = url => (url.pathname.endsWith("/") ? url.pathname + "index.html" : url.pathname);
  return (
    a.origin === b.origin &&
    page(a) === page(b) &&
    decodeURIComponent(a.search) === decodeURIComponent(b.search)
  );
}

// previousUrl：1つ前のページがこれなら、そこに戻って新しいページに置き換える
//              （タイトルを変えたときの、古いタイトルの記事ページ）
function leaveAfterSave(targetUrl, previousUrl) {
  const target = new URL(targetUrl, location.href);

  try {
    const from = document.referrer ? new URL(document.referrer) : null;

    if (from && history.length > 1) {
      if (samePage(from, target)) {
        history.back();
        return;
      }

      if (previousUrl && samePage(from, new URL(previousUrl, location.href))) {
        sessionStorage.setItem("yatsuraWikiGoTo", target.href);
        history.back();
        return;
      }
    }
  } catch (error) {
    // うまく判定できなければ下の方法で移る
  }

  location.replace(target.href);
}

// 前のページから引き継いだお知らせを出す
const nextNotice = takeNextNotice();

if (nextNotice) {
  showNotice(nextNotice, false);
}

document.querySelectorAll(".loading-message").forEach(element => element.remove());


// ==============================
// ランダムな記事
// ==============================

document.querySelectorAll(".random-article-link").forEach(link => {
  link.addEventListener("click", event => {
    event.preventDefault();

    const currentTitle = new URLSearchParams(location.search).get("name");
    let candidates = getPublishedArticles();

    // 今見ている記事以外から選ぶ
    if (candidates.length > 1) {
      candidates = candidates.filter(article => article.title !== currentTitle);
    }

    if (candidates.length === 0) {
      alert("まだ記事がありません。");
      return;
    }

    const picked =
      candidates[Math.floor(Math.random() * candidates.length)];

    location.href = articleUrl(picked.title);
  });
});


// ==============================
// 記事ページ
// ==============================

if (document.getElementById("article-title")) {
  // 読み込んだ記事の中に無ければ、タイトルで直接探してみる
  // （記事の目次がまだ新しくなっていないときのため）
  const wantedTitle = new URLSearchParams(location.search).get("name");

  if (wikiReady && wantedTitle && !findArticle(wantedTitle)) {
    try {
      const found = await store.findPublishedArticle(wantedTitle);
      if (found) articleCache.push(found);
    } catch (error) {
      // 見つからなければ「記事が見つかりません」と出す
    }
  }

  renderArticlePage();
}

function renderArticlePage() {
  const articleName =
    new URLSearchParams(location.search).get("name") || "";

  const allArticles = loadArticles();
  const savedArticle = findArticle(articleName, allArticles);
  const article = savedArticle || articles[articleName] || null;

  const titleElement = document.getElementById("article-title");
  const intro = document.querySelector(".article-note");

  // ---------- 記事が見つからないとき ----------
  if (!article) {
    titleElement.textContent = "記事が見つかりません";
    document.title = "記事が見つかりません - 奴らWiki";

    intro.textContent = "指定された記事はまだ作成されていません。";

    if (articleName) {
      const createLink = document.createElement("p");
      const link = document.createElement("a");
      link.href = createUrl(articleName);
      link.textContent = "「" + articleName + "」の記事を作成する →";
      createLink.appendChild(link);
      intro.after(createLink);
    }

    document.querySelector(".toc").hidden = true;
    document.getElementById("related").hidden = true;
    return;
  }

  // ---------- タイトル ----------
  document.title = article.title + " - 奴らWiki";
  titleElement.textContent = article.title;

  // ---------- 編集・削除のリンク（保存した記事だけ） ----------
  const editLink = document.getElementById("edit-link");
  const deleteLink = document.getElementById("delete-link");

  if (savedArticle) {
    editLink.href = editUrl(article.title);
    editLink.hidden = false;
    deleteLink.hidden = false;

    const copyLink = document.getElementById("copy-link");
    copyLink.href = "create.html?copy=" + encodeURIComponent(article.title);
    copyLink.hidden = false;

    deleteLink.addEventListener("click", event => {
      event.preventDefault();
      deleteArticle(article);
    });
  }

  // ---------- 下書きのお知らせ ----------
  if (article.draft) {
    const banner = document.getElementById("draft-banner");
    banner.hidden = false;
    document.getElementById("draft-edit-link").href = editUrl(article.title);
  }

  // ---------- パンくずリスト ----------
  renderBreadcrumb(article, allArticles);

  // ---------- 概要 ----------
  const summary = document.getElementById("article-summary");

  if (article.overview) {
    summary.textContent = "";
    summary.appendChild(createWikiLinkFragment(article.overview));
    summary.hidden = false;
  }

  // ---------- メイン画像 ----------
  const mainImageContainer = document.getElementById("main-image-container");
  const articleMainImage = document.getElementById("article-main-image");

  if (article.mainImageId) {
    store.getImage(article.mainImageId).then(src => {
      if (!src) return;
      articleMainImage.src = src;
      articleMainImage.alt = article.title;
      mainImageContainer.hidden = false;
    });
  } else if (article.mainImage) {
    articleMainImage.src = article.mainImage;
    articleMainImage.alt = article.title;
    mainImageContainer.hidden = false;
  }

  // ---------- 読み方（記事名の右）・分類（記事名の下） ----------
  renderArticleMeta(article);

  // ---------- 導入文 ----------
  if (article.introHtml !== undefined) {
    intro.innerHTML = article.introHtml;

    // 閲覧画面では画像幅の選択欄を消す
    intro.querySelectorAll(".image-width-control").forEach(control => {
      control.remove();
    });
  } else {
    intro.textContent = article.intro || article.body || "";
  }

  // 以前の形式の情報テンプレート（記事全体）は、導入文の先頭に表として表示
  const oldInfobox = (article.infobox || []).filter(item => item.label && item.value);

  if (oldInfobox.length > 0) {
    intro.prepend(createInfoboxElement(oldInfobox, { title: article.title }));
  }

  tidyFontSpans(intro);
  convertWikiLinksInElement(intro);
  loadImagesIn(intro);

  // ---------- 目次と見出し ----------
  const toc = document.querySelector(".toc ol");
  toc.innerHTML = "";

  let lastElement = document.querySelector(".toc");
  const sections = article.sections || [];

  sections.forEach((section, index) => {
    const sectionId = "section-" + (index + 1);
    const sectionTitle = section.title || "（無題の見出し）";

    // 目次
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.href = "#" + sectionId;
    link.textContent = sectionTitle;

    // 目次を押したら、その見出しを開く
    link.addEventListener("click", () => {
      const target = document.getElementById(sectionId);
      if (target) target.open = true;
    });

    li.appendChild(link);
    toc.appendChild(li);

    // 見出し本体
    const details = document.createElement("details");
    details.className = "wiki-section";
    details.id = sectionId;
    details.open = false;

    const summaryElement = document.createElement("summary");
    summaryElement.textContent = sectionTitle;

    const sectionContent = document.createElement("div");
    sectionContent.className = "wiki-section-content";

    renderSectionBody(section, sectionContent);
    renderSectionInfobox(section, sectionContent);

    details.append(summaryElement, sectionContent);
    lastElement.after(details);
    lastElement = details;
  });

  // ---------- 関連項目 ----------
  const hasRelated = renderRelated(article, allArticles);

  if (hasRelated) {
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.href = "#related";
    link.textContent = "関連項目";
    li.appendChild(link);
    toc.appendChild(li);
  }

  if (toc.children.length === 0) {
    document.querySelector(".toc").hidden = true;
  }
}

// 見出しの本文を表示する
function renderSectionBody(section, container) {
  // 新形式：リッチエディタの内容
  if (section.html) {
    container.innerHTML = section.html;

    container.querySelectorAll(".image-width-control").forEach(control => {
      control.remove();
    });

    tidyFontSpans(container);
    convertWikiLinksInElement(container);
    loadImagesIn(container);
    return;
  }

  // 以前の形式（ブロック）
  if (Array.isArray(section.blocks) && section.blocks.length > 0) {
    section.blocks.forEach(block => {
      if (block.type === "text") {
        const paragraph = document.createElement("p");
        paragraph.appendChild(createWikiLinkFragment(block.text));
        paragraph.style.fontSize = (Number(block.fontSize) || 16) + "px";
        container.appendChild(paragraph);

      } else if (block.type === "image" && block.image) {
        const figure = document.createElement("figure");
        figure.style.margin = "14px 0";

        const image = document.createElement("img");
        image.src = block.image;
        image.alt = block.caption || section.title || "";
        image.style.width = (Number(block.width) || 100) + "%";
        image.style.maxWidth = "100%";
        image.style.maxHeight = "600px";
        image.style.height = "auto";
        image.style.display = "block";
        figure.appendChild(image);

        if (block.caption) {
          const caption = document.createElement("figcaption");
          caption.className = "image-caption";
          caption.textContent = block.caption;
          figure.appendChild(caption);
        }

        container.appendChild(figure);
      }
    });
    return;
  }

  // もっと前の形式（文字だけ＋画像1枚）
  const paragraph = document.createElement("p");
  paragraph.appendChild(createWikiLinkFragment(section.text));
  container.appendChild(paragraph);

  if (section.image) {
    const image = document.createElement("img");
    image.src = section.image;
    image.alt = section.imageCaption || section.title || "";
    image.style.maxWidth = "100%";
    image.style.maxHeight = "500px";
    image.style.display = "block";
    image.style.marginTop = "12px";
    container.appendChild(image);

    if (section.imageCaption) {
      const caption = document.createElement("p");
      caption.className = "image-caption";
      caption.textContent = section.imageCaption;
      container.appendChild(caption);
    }
  }
}

// 以前の形式の情報テンプレート（見出しごと）は、本文の最後に表として表示
function renderSectionInfobox(section, container) {
  const items = (section.infobox || []).filter(item => item.label && item.value);
  if (items.length === 0) return;

  const box = createInfoboxElement(items);
  container.appendChild(box);
  convertWikiLinksInElement(box);
}

// 情報欄の1行を作る
function createInfoRow(label, value) {
  const row = document.createElement("tr");
  const heading = document.createElement("th");
  const cell = document.createElement("td");

  heading.textContent = label;

  if (typeof value === "string") {
    cell.textContent = value;
  } else {
    cell.appendChild(value);
  }

  row.append(heading, cell);
  return row;
}

// 情報テンプレート（表）を作る
function createInfoboxElement(items, options = {}) {
  const box = document.createElement("div");
  box.className = "wiki-infobox";
  box.dataset.align = options.align || "right";
  box.style.width = (options.width || 50) + "%";

  const title = document.createElement("div");
  title.className = "wiki-infobox-title";
  title.textContent = options.title || "";

  const table = document.createElement("table");
  const body = document.createElement("tbody");

  items.forEach(item => {
    body.appendChild(createInfoRow(item.label || "", item.value || ""));
  });

  table.appendChild(body);
  box.append(title, table);

  return box;
}

// 読み方は記事名の右に、分類は記事名の下に小さく表示する
function renderArticleMeta(article) {
  const reading = document.getElementById("article-reading");

  if (article.reading) {
    reading.textContent = article.reading;
    reading.hidden = false;
  }

  const meta = document.getElementById("article-meta");
  meta.innerHTML = "";

  if (article.category) {
    const category = document.createElement("span");
    const link = document.createElement("a");
    link.href = categoryUrl(article.category);
    link.textContent = article.category;
    category.append("分類：", link);
    meta.appendChild(category);
  }

  meta.hidden = meta.children.length === 0;
}

// パンくずリスト（例：おとこ星 › おとこ王国 › 今の記事）
function renderBreadcrumb(article, allArticles) {
  const nav = document.getElementById("breadcrumb");
  if (!article.parent) return;

  // 親 → そのまた親…とさかのぼる（ループ防止のため最大10段）
  const chain = [];
  const visited = new Set([article.title]);
  let parentTitle = article.parent;

  while (parentTitle && !visited.has(parentTitle) && chain.length < 10) {
    visited.add(parentTitle);
    chain.unshift(parentTitle);

    const parent = findArticle(parentTitle, allArticles);

    parentTitle = parent ? parent.parent : "";
  }

  nav.innerHTML = "";

  chain.forEach(title => {
    nav.appendChild(createWikiLinkElement(title, title));

    const separator = document.createElement("span");
    separator.className = "breadcrumb-separator";
    separator.textContent = "›";
    nav.appendChild(separator);
  });

  const current = document.createElement("span");
  current.textContent = article.title;
  nav.appendChild(current);

  nav.hidden = false;
}

// 記事の下の「関連項目」
function renderRelated(article, allArticles) {
  const section = document.getElementById("related");
  const container = document.getElementById("related-content");

  const others = getPublishedArticles(allArticles).filter(
    item => item.title !== article.title
  );

  const linkPattern = createLinkPattern(article.title);

  // 下位の記事（この記事を親にしている記事）
  const children = others.filter(item => item.parent === article.title);

  // この記事にリンクしている記事
  const backlinks = others.filter(item => articleLinksTo(item, linkPattern));

  // 同じ分類の記事（新しい順に10件）
  const sameCategory = others
    .filter(item => item.category === article.category)
    .sort((a, b) => getUpdatedTime(b) - getUpdatedTime(a))
    .slice(0, 10);

  const groups = [
    ["下位の記事", children],
    ["この記事にリンクしている記事", backlinks],
    ["同じ分類（" + article.category + "）の記事", sameCategory]
  ];

  container.innerHTML = "";

  groups.forEach(([heading, items]) => {
    if (items.length === 0) return;

    const title = document.createElement("h3");
    title.textContent = heading;

    const list = document.createElement("ul");

    items.forEach(item => {
      const li = document.createElement("li");
      const link = document.createElement("a");
      link.href = articleUrl(item.title);
      link.textContent = item.title;
      li.appendChild(link);
      list.appendChild(li);
    });

    container.append(title, list);
  });

  if (article.category) {
    const more = document.createElement("p");
    const link = document.createElement("a");
    link.href = categoryUrl(article.category);
    link.textContent = "分類「" + article.category + "」の記事をすべて見る →";
    more.appendChild(link);
    container.appendChild(more);
  }

  if (container.children.length === 0) {
    section.hidden = true;
    return false;
  }

  return true;
}

// 記事を削除する
async function deleteArticle(article) {
  if (!(await requireLogin("記事を削除するにはログインが必要です。"))) return;

  const title = article.title;
  const list = loadArticles();
  const childCount = list.filter(item => item.parent === title).length;

  let confirmMessage =
    "「" + title + "」を削除しますか？\nこの操作は取り消せません。";

  if (childCount > 0) {
    confirmMessage +=
      "\n\nこの記事を親記事にしている記事が " + childCount + " 件あります。";
  }

  if (!confirm(confirmMessage)) return;

  try {
    await store.deleteArticle(article.id);
    markDataChanged();
  } catch (error) {
    alert("削除できませんでした：" + error.message);
    return;
  }

  // 記事で使っていた画像も消す（失敗しても記事の削除は完了している）
  const imageIds = [...collectImageIds(article)];

  if (imageIds.length > 0) {
    await store.deleteImages(imageIds).catch(() => {});
  }

  alert("「" + title + "」を削除しました。");
  leaveAfterSave("index.html");
}


// ==============================
// トップページ
// ==============================

// 記事数
const articleCountElement = document.getElementById("article-count");

if (articleCountElement) {
  articleCountElement.textContent =
    Object.keys(articles).length + getPublishedArticles().length;
}

// 最近更新された記事
const recentArticlesElement = document.getElementById("recent-articles");

if (recentArticlesElement) {
  const recent = getPublishedArticles()
    .sort((a, b) => getUpdatedTime(b) - getUpdatedTime(a))
    .slice(0, RECENT_ARTICLE_LIMIT);

  recentArticlesElement.innerHTML = "";

  if (recent.length === 0) {
    recentArticlesElement.innerHTML =
      '<p>まだ記事がありません。<a href="create.html">最初の記事を作成してみましょう →</a></p>';
  }

  recent.forEach(article => {
    const time = getUpdatedTime(article);
    const note = time ? formatDate(time) + " 更新" : "";
    recentArticlesElement.appendChild(createArticleListItem(article, note));
  });
}

// 下書き一覧
const draftArticlesElement = document.getElementById("draft-articles");

if (draftArticlesElement) {
  const drafts = getDraftArticles()
    .sort((a, b) => getUpdatedTime(b) - getUpdatedTime(a));

  if (drafts.length > 0) {
    document.getElementById("draft-section").hidden = false;
    draftArticlesElement.innerHTML = "";

    drafts.forEach(article => {
      const item = createArticleListItem(
        article,
        formatDate(getUpdatedTime(article)) + " 保存"
      );

      const edit = document.createElement("a");
      edit.href = editUrl(article.title);
      edit.className = "draft-edit-button";
      edit.textContent = "続きを書く";
      item.appendChild(edit);

      draftArticlesElement.appendChild(item);
    });
  }
}

// このブラウザに残っている以前の記事を Firebase に移す
if (articleCountElement && wikiReady) {
  const localArticles = readLocalArticles();
  const alreadyUploaded = localStorage.getItem(STORAGE_KEY + "Uploaded") === "yes";

  if (localArticles.length > 0 && !alreadyUploaded) {
    showUploadBanner(localArticles);
  }
}

function readLocalArticles() {
  try {
    const list = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(list) ? list.filter(article => article && article.title) : [];
  } catch (error) {
    return [];
  }
}

function showUploadBanner(localArticles) {
  const banner = document.createElement("section");
  banner.className = "upload-banner";

  const text = document.createElement("p");
  text.textContent =
    "このブラウザに、以前作った記事が " + localArticles.length +
    " 件残っています。アップロードすると、みんなが見られるようになります。";

  const status = document.createElement("p");
  status.className = "upload-status";

  const uploadButton = document.createElement("button");
  uploadButton.type = "button";
  uploadButton.className = "upload-button";
  uploadButton.textContent = "Wikiにアップロードする";

  uploadButton.addEventListener("click", async () => {
    if (!(await requireLogin("アップロードするにはログインが必要です。"))) return;

    uploadButton.disabled = true;

    try {
      const result = await uploadLocalArticles(localArticles, status);
      localStorage.setItem(STORAGE_KEY + "Uploaded", "yes");

      alert(uploadResultMessage(result));
      location.reload();
    } catch (error) {
      status.textContent = "アップロードできませんでした：" + error.message;
      uploadButton.disabled = false;
    }
  });

  banner.append(text, uploadButton, status);
  document.querySelector(".welcome").after(banner);
}

function uploadResultMessage(result) {
  let message = result.done + " 件の記事をアップロードしました。";

  if (result.skipped.length > 0) {
    message +=
      "\n同じタイトルの記事がすでにあったため、次の記事はアップロードしませんでした：\n" +
      result.skipped.join("、");
  }

  return message;
}

// バックアップ（export.html で保存したもの）から記事を取り込む
const importSection = document.getElementById("import-section");

if (importSection && wikiReady && store.currentUser()) {
  importSection.hidden = false;

  const fileInput = document.getElementById("import-file");
  const textInput = document.getElementById("import-text");
  const importButton = document.getElementById("import-button");
  const importStatus = document.getElementById("import-status");

  importButton.addEventListener("click", async () => {
    let text = textInput.value.trim();

    if (fileInput.files[0]) {
      text = await fileInput.files[0].text();
    }

    let list;

    try {
      list = JSON.parse(text);
    } catch (error) {
      importStatus.textContent =
        "読み込めませんでした。バックアップのファイルか、コピーした内容を確認してください。";
      return;
    }

    list = Array.isArray(list) ? list.filter(article => article && article.title) : [];

    if (list.length === 0) {
      importStatus.textContent = "取り込める記事が見つかりませんでした。";
      return;
    }

    if (!confirm(list.length + " 件の記事を取り込みますか？")) return;

    importButton.disabled = true;

    try {
      const result = await uploadLocalArticles(list, importStatus);
      alert(uploadResultMessage(result));
      location.reload();
    } catch (error) {
      importStatus.textContent = "取り込めませんでした：" + error.message;
      importButton.disabled = false;
    }
  });
}

// 本文の中の画像を Firebase に移す
async function moveInlineImages(html) {
  const box = document.createElement("div");
  box.innerHTML = html || "";

  for (const image of box.querySelectorAll('img[src^="data:"]')) {
    const data = await fitImageDataUrl(image.getAttribute("src"));
    image.dataset.imageId = await store.uploadImage(data);
    image.removeAttribute("src");
  }

  return box.innerHTML;
}

// 文字を HTML の中に安全に入れられる形にする
function escapeHtml(text) {
  const box = document.createElement("div");
  box.textContent = String(text || "");
  return box.innerHTML;
}

// 以前の形式の見出しを、今の形式（html）にする
function legacySectionHtml(section) {
  if (Array.isArray(section.blocks) && section.blocks.length > 0) {
    return section.blocks.map(block => {
      if (block.type === "image" && block.image) {
        return '<figure class="wiki-image" data-align="center" style="width: ' +
          (Number(block.width) || 100) + '%;"><img src="' + block.image + '" alt="">' +
          (block.caption ? "<figcaption>" + escapeHtml(block.caption) + "</figcaption>" : "") +
          "</figure>";
      }
      return "<div>" + escapeHtml(block.text) + "</div>";
    }).join("");
  }

  let html = "<div>" + escapeHtml(section.text) + "</div>";

  if (section.image) {
    html += '<figure class="wiki-image" data-align="center" style="width: 100%;"><img src="' +
      section.image + '" alt="">' +
      (section.imageCaption ? "<figcaption>" + escapeHtml(section.imageCaption) + "</figcaption>" : "") +
      "</figure>";
  }

  return html;
}

async function uploadLocalArticles(localArticles, status) {
  markDataChanged();

  const existingTitles = new Set(loadArticles().map(article => article.title));
  const skipped = [];
  let done = 0;

  for (const [index, old] of localArticles.entries()) {
    status.textContent =
      "アップロード中…（" + (index + 1) + " / " + localArticles.length + "）" + old.title;

    if (existingTitles.has(old.title)) {
      skipped.push(old.title);
      continue;
    }

    const article = { ...old, draft: Boolean(old.draft) };
    delete article.id;

    if (old.introHtml !== undefined) {
      article.introHtml = await moveInlineImages(old.introHtml);
    }

    article.sections = [];

    for (const section of old.sections || []) {
      const html = section.html || legacySectionHtml(section);

      article.sections.push({
        id: section.id,
        title: section.title || "",
        html: await moveInlineImages(html),
        text: section.text || "",
        infobox: section.infobox
      });
    }

    if (old.mainImage && old.mainImage.startsWith("data:")) {
      article.mainImageId = await store.uploadImage(await fitImageDataUrl(old.mainImage));
    }

    article.mainImage = undefined;
    article.createdAt = old.createdAt || Date.now();
    article.updatedAt = old.updatedAt || Date.now();

    await store.createArticle(article);
    existingTitles.add(old.title);
    done++;
  }

  return { done, skipped };
}

// 分類の一覧（トップページ）
const categoryListElement = document.getElementById("category-list");

if (categoryListElement) {
  renderCategoryLinks(categoryListElement, getPublishedArticles());
}


// ==============================
// 検索画面（タイトル・読み方・分類・概要・本文）
// ==============================

// ひらがな・カタカナ、全角・半角、大文字・小文字の違いを無視する
function normalizeForSearch(text) {
  return String(text || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, char =>
      String.fromCharCode(char.charCodeAt(0) - 0x60)
    );
}

// キーワードに合う記事を、合っている順に並べて返す
function searchArticles(rawKeyword) {
  const keyword = normalizeForSearch(rawKeyword.trim());
  if (!keyword) return [];

  const results = [];

  getPublishedArticles().forEach(article => {
    const title = normalizeForSearch(article.title);
    const reading = normalizeForSearch(article.reading);

    let score = 0;

    if (title === keyword || reading === keyword) {
      score = 5; // 完全に一致
    } else if (title.startsWith(keyword) || reading.startsWith(keyword)) {
      score = 4; // 先頭が一致
    } else if (title.includes(keyword) || reading.includes(keyword)) {
      score = 3; // タイトル・読み方に含まれる
    } else if (
      normalizeForSearch(article.category).includes(keyword) ||
      normalizeForSearch(article.overview).includes(keyword)
    ) {
      score = 2; // 分類・概要に含まれる
    } else if (normalizeForSearch(getArticleText(article)).includes(keyword)) {
      score = 1; // 本文に含まれる
    }

    if (score > 0) {
      results.push({ article, score });
    }
  });

  return results
    .sort((a, b) => b.score - a.score)
    .map(result => result.article);
}

// 検索結果の1行（画像・タイトル・説明）
function createSearchResultItem(article) {
  const link = document.createElement("a");
  link.className = "search-item";
  link.href = articleUrl(article.title);

  const thumbnail = document.createElement("div");
  thumbnail.className = "search-item-thumbnail";

  if (article.mainImageId || article.mainImage) {
    const image = document.createElement("img");
    image.alt = "";

    if (article.mainImageId) {
      store.getImage(article.mainImageId).then(src => {
        if (src) image.src = src;
      });
    } else {
      image.src = article.mainImage;
    }

    thumbnail.appendChild(image);
  } else {
    thumbnail.classList.add("no-image");
    thumbnail.innerHTML =
      '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">' +
      '<path d="M4 5h16v14H4z" fill="none" stroke="currentColor" stroke-width="1.8"/>' +
      '<path d="M6 17l4-5 3 3.5 2-2.5 3 4z" fill="currentColor"/>' +
      '<circle cx="9" cy="9" r="1.6" fill="currentColor"/></svg>';
  }

  const text = document.createElement("div");
  text.className = "search-item-text";

  const title = document.createElement("div");
  title.className = "search-item-title";
  title.textContent = article.title;

  const description = document.createElement("div");
  description.className = "search-item-description";
  description.textContent =
    getArticleSummary(article, 60) || article.category || "";

  text.append(title, description);
  link.append(thumbnail, text);

  return link;
}

// 検索画面
const searchPageInput = document.getElementById("search-page-input");

if (searchPageInput) {
  const resultsElement = document.getElementById("search-page-results");
  const headingElement = document.getElementById("search-page-heading");
  const backButton = document.getElementById("search-back");

  // ← ボタン：前のページに戻る（前のページがなければトップへ）
  backButton.addEventListener("click", event => {
    if (document.referrer && history.length > 1) {
      event.preventDefault();
      history.back();
    }
  });

  function showSearchResults() {
    const keyword = searchPageInput.value.trim();
    resultsElement.innerHTML = "";

    // 何も入力していないときは、最近更新された記事を出す
    if (!keyword) {
      const recent = getPublishedArticles()
        .sort((a, b) => getUpdatedTime(b) - getUpdatedTime(a))
        .slice(0, RECENT_ARTICLE_LIMIT);

      headingElement.textContent = recent.length > 0 ? "最近更新された記事" : "";
      recent.forEach(article => {
        resultsElement.appendChild(createSearchResultItem(article));
      });
      return;
    }

    const results = searchArticles(keyword);

    if (results.length === 0) {
      headingElement.textContent = "「" + keyword + "」に一致する記事はありません";

      const create = document.createElement("a");
      create.className = "search-create-link";
      create.href = createUrl(keyword);
      create.textContent = "「" + keyword + "」の記事を作成する →";
      resultsElement.appendChild(create);
      return;
    }

    headingElement.textContent = results.length + " 件の記事";
    results.forEach(article => {
      resultsElement.appendChild(createSearchResultItem(article));
    });
  }

  // 入力するたびに結果を更新
  searchPageInput.addEventListener("input", showSearchResults);

  // Enter（スマホの「検索」ボタン）でキーボードを閉じる
  searchPageInput.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      searchPageInput.blur();
    }
  });

  // search.html?q=〇〇 で開いたときはその言葉で検索
  // （読み込み中にすでに入力していた文字は消さない）
  const queryFromUrl = new URLSearchParams(location.search).get("q");
  if (queryFromUrl) searchPageInput.value = queryFromUrl;
  showSearchResults();
  searchPageInput.focus();
}


// ==============================
// 分類ページ
// ==============================

const categoryTitleElement = document.getElementById("category-title");

if (categoryTitleElement) {
  const categoryName = new URLSearchParams(location.search).get("name");
  const listElement = document.getElementById("category-articles");
  const description = document.getElementById("category-description");
  const published = getPublishedArticles();

  if (categoryName) {
    // ある分類の記事一覧
    document.title = "分類：" + categoryName + " - 奴らWiki";
    categoryTitleElement.textContent = "分類：" + categoryName;

    const items = published
      .filter(article => (article.category || "その他") === categoryName)
      .sort((a, b) =>
        (a.reading || a.title).localeCompare(b.reading || b.title, "ja")
      );

    description.textContent =
      "この分類には " + items.length + " 個の記事があります（読み方順）。";

    listElement.innerHTML = "";

    if (items.length === 0) {
      listElement.innerHTML = "<p>この分類の記事はまだありません。</p>";
    }

    items.forEach(article => {
      listElement.appendChild(createArticleListItem(article));
    });

    const createLink = document.getElementById("category-create-link");
    createLink.href =
      "create.html?category=" + encodeURIComponent(categoryName);
    createLink.textContent =
      "分類「" + categoryName + "」の記事を作成する →";
    createLink.parentElement.hidden = false;

  } else {
    // 分類の一覧
    categoryTitleElement.textContent = "分類の一覧";
    description.textContent = "分類を選ぶと、その分類の記事を一覧で見られます。";

    const list = document.createElement("ul");
    list.className = "category-list";
    renderCategoryLinks(list, published);

    listElement.innerHTML = "";
    listElement.appendChild(list);
  }
}


// ==============================
// 記事作成・編集ページ
// ==============================

if (document.getElementById("create-form")) {
  setupCreatePage();
}

function setupCreatePage() {
  const createForm = document.getElementById("create-form");

  // 新しい記事か編集かで、見出しと説明を変える（読み込みが終わってから表示する）
  const pageParams = new URLSearchParams(location.search);
  const isEditMode = pageParams.has("edit");
  const isCopyMode = !isEditMode && pageParams.has("copy");
  const heading = document.getElementById("create-heading");
  const lead = document.getElementById("create-lead");

  if (isEditMode) {
    heading.textContent = "記事を編集";
    lead.textContent = "記事の内容を変更します。";
    document.title = "記事を編集 - 奴らWiki";
  } else if (isCopyMode) {
    heading.textContent = "記事をコピーして作成";
    lead.textContent =
      "「" + pageParams.get("copy") + "」の内容をもとに、新しい記事を作ります。" +
      "タイトルを入れて、変えたいところを書き換えてください。（元の記事は変わりません）";
    document.title = "記事をコピーして作成 - 奴らWiki";
  } else {
    heading.textContent = "新しい記事を作成";
    lead.textContent = "奴らの世界に関する新しい記事を作成します。";
  }

  heading.hidden = false;
  lead.hidden = false;

  // 記事を書くにはログインが必要
  if (!wikiReady || !store.currentUser()) {
    createForm.hidden = true;
    document.querySelector(".wiki-link-help").hidden = true;

    if (wikiReady) {
      const box = document.createElement("div");
      box.className = "login-required";

      const text = document.createElement("p");
      text.textContent = "記事を書いたり編集したりするには、Googleアカウントでのログインが必要です。";

      const button = document.createElement("button");
      button.type = "button";
      button.className = "upload-button";
      button.textContent = "Googleアカウントでログイン";
      button.addEventListener("click", signInAndReload);

      box.append(text, button);
      createForm.before(box);
    }

    return;
  }

  createForm.hidden = false;
  document.querySelector(".wiki-link-help").hidden = false;

  const urlParams = new URLSearchParams(location.search);
  const editTitle = urlParams.get("edit");

  const allArticles = loadArticles();
  const articleToEdit = editTitle ? findArticle(editTitle, allArticles) : null;

  // コピーして作るときの、元の記事
  const copyTitle = urlParams.get("copy");
  const articleToCopy = !editTitle && copyTitle ? findArticle(copyTitle, allArticles) : null;

  // コピーした画像の準備が終わるまで保存を待つため
  let copyReady = Promise.resolve();

  const titleInput = document.getElementById("title-input");
  const readingInput = document.getElementById("reading-input");
  const categoryInput = document.getElementById("category-input");
  const overviewInput = document.getElementById("overview-input");
  const parentInput = document.getElementById("parent-input");
  const introArea = document.getElementById("intro-input");
  const message = document.getElementById("create-message");

  const sectionsContainer = document.getElementById("sections-container");
  const addSectionButton = document.getElementById("add-section-button");
  const saveDraftButton = document.getElementById("save-draft-button");
  const submitButton = document.getElementById("publish-button");

  function showMessage(text, isError) {
    message.textContent = text;
    message.className = isError ? "form-message error" : "form-message";
    message.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  // ---------- 分類の選択肢 ----------
  // 編集・コピーのときは元の記事の分類、それ以外は分類ページから来たときの分類
  const initialCategory = articleToEdit
    ? articleToEdit.category
    : articleToCopy
      ? articleToCopy.category
      : urlParams.get("category");

  categoryInput.innerHTML = "";

  const categoryOptions = [...CATEGORIES];

  // 以前の分類名で保存された記事も選べるようにする
  if (initialCategory && !categoryOptions.includes(initialCategory)) {
    categoryOptions.push(initialCategory);
  }

  categoryOptions.forEach(category => {
    const option = document.createElement("option");
    option.value = category;
    option.textContent = category;
    categoryInput.appendChild(option);
  });

  categoryInput.value =
    initialCategory && categoryOptions.includes(initialCategory)
      ? initialCategory
      : "人物";

  // ---------- 親記事の候補（入力すると候補が出る） ----------
  const parentOptions = document.getElementById("parent-options");

  allArticles
    .filter(article => article.title !== editTitle)
    .forEach(article => {
      const option = document.createElement("option");
      option.value = article.title;
      parentOptions.appendChild(option);
    });

  // ---------- 赤いリンクから来たときのタイトル ----------
  const titleFromLink = urlParams.get("title");

  if (titleFromLink && !editTitle) {
    titleInput.value = titleFromLink;
  }





  // ==============================
  // メイン画像
  // ==============================

  const mainImageInput = document.getElementById("main-image-input");
  const mainImagePreview = document.getElementById("main-image-preview");
  const mainImagePlaceholder = document.getElementById("main-image-placeholder");
  const removeMainImageButton = document.getElementById("remove-main-image");

  // 新しく選んだ画像（保存するときにアップロードする）
  let mainImageData = "";
  // すでに保存してある画像の id
  let mainImageId = "";

  function showMainImage(data) {
    mainImageData = data;
    mainImageId = "";
    showMainImagePreview(data);
  }

  function showMainImagePreview(data) {
    mainImagePreview.src = data;
    mainImagePreview.style.display = "block";
    mainImagePlaceholder.style.display = "none";
    removeMainImageButton.style.display = "block";
  }

  mainImageInput.addEventListener("change", () => {
    const file = mainImageInput.files[0];

    mainImageInput.value = "";
    if (!file) return;

    readImageFile(file, 1200)
      .then(showMainImage)
      .catch(error => alert(error.message));
  });

  removeMainImageButton.addEventListener("click", () => {
    mainImageData = "";
    mainImageId = "";
    mainImageInput.value = "";
    mainImagePreview.removeAttribute("src");
    mainImagePreview.style.display = "none";
    mainImagePlaceholder.style.display = "block";
    removeMainImageButton.style.display = "none";
  });


  // ==============================
  // 本文の編集欄（文字の大きさ・画像）
  // ==============================

  // 文字の大きさ（標準の大きさに対する倍率）
  const FONT_SIZES = [
    { label: "小", scale: 0.8 },
    { label: "標準", scale: 1 },
    { label: "大", scale: 1.3 },
    { label: "特大", scale: 1.7 },
    { label: "巨大", scale: 2.2 }
  ];

  // 記事ページでも編集画面でも同じ比率で表示されるように、
  // 「標準の大きさ × 倍率」の形で保存する
  function fontSizeValue(scale) {
    return scale === 1
      ? "var(--wiki-base-size)"
      : "calc(var(--wiki-base-size) * " + scale + ")";
  }

  // 編集欄ごとに、最後のカーソル位置・選択範囲を覚えておく
  // （スマホではボタンを押すと選択が外れることがあるため）
  const savedRanges = new WeakMap();

  document.addEventListener("selectionchange", () => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    const node = selection.anchorNode;
    const element = node && (node.nodeType === 1 ? node : node.parentElement);
    const area = element && element.closest(".rich-editor");

    if (area) {
      savedRanges.set(area, selection.getRangeAt(0).cloneRange());
    }
  });

  // 編集欄の中の今のカーソル位置を取得する
  function getEditorRange(area) {
    const selection = window.getSelection();

    if (
      selection.rangeCount > 0 &&
      area.contains(selection.getRangeAt(0).commonAncestorContainer)
    ) {
      return selection.getRangeAt(0);
    }

    const saved = savedRanges.get(area);

    if (saved && area.contains(saved.commonAncestorContainer)) {
      selection.removeAllRanges();
      selection.addRange(saved);
      return saved;
    }

    return null;
  }

  // ボタンを押してもカーソル位置が消えないようにする
  function keepSelectionOnPress(button) {
    button.addEventListener("mousedown", event => event.preventDefault());
  }

  // ノードが画像や表の中にあれば、その画像・表を返す
  function closestBlock(node, area) {
    const element = node && (node.nodeType === 1 ? node : node.parentElement);
    const block = element && element.closest(BLOCK_SELECTOR);
    return block && area.contains(block) ? block : null;
  }

  // 文字の大きさを変える
  // ・選んだ範囲の「文字」の部分だけに大きさを付ける（行のまとまりは触らないので、改行が増えない）
  // ・すでに大きさが付いている文字は、その設定を書き換える（重ねない）
  // ・選んだ範囲の端が [[ ]] の途中なら、[[ ]] 全体まで広げる（リンクが切れないように）
  function isFontSpan(node) {
    return node && node.nodeType === Node.ELEMENT_NODE &&
      node.tagName === "SPAN" && node.style.fontSize !== "";
  }

  // 選んだ範囲の端が [[ ]] の途中なら広げる
  function expandRangeToWikiLinks(range) {
    const start = range.startContainer;

    if (start.nodeType === Node.TEXT_NODE) {
      const before = start.textContent.slice(0, range.startOffset);
      const open = before.lastIndexOf("[[");

      if (open > before.lastIndexOf("]]") && start.textContent.indexOf("]]", open) !== -1) {
        range.setStart(start, open);
      }
    }

    const end = range.endContainer;

    if (end.nodeType === Node.TEXT_NODE) {
      const before = end.textContent.slice(0, range.endOffset);
      const open = before.lastIndexOf("[[");
      const close = end.textContent.indexOf("]]", Math.max(open, 0));

      if (open > before.lastIndexOf("]]") && close !== -1 && close + 2 > range.endOffset) {
        range.setEnd(end, close + 2);
      }
    }
  }

  // 範囲の中の文字（text node）を、端で切り分けてから集める
  function collectTextNodesInRange(area, range) {
    let startNode = range.startContainer;
    let startOffset = range.startOffset;
    let endNode = range.endContainer;
    let endOffset = range.endOffset;

    // 終わりの端で切る（先に終わりを切ると、始まりの位置がずれない）
    if (endNode.nodeType === Node.TEXT_NODE && endOffset < endNode.textContent.length) {
      endNode.splitText(endOffset);
    }

    // 始まりの端で切る
    if (startNode.nodeType === Node.TEXT_NODE && startOffset > 0) {
      const rest = startNode.splitText(startOffset);
      if (endNode === startNode) {
        endNode = rest;
        endOffset = endOffset - startOffset;
      }
      startNode = rest;
      startOffset = 0;
    }

    const exact = document.createRange();
    exact.setStart(startNode, startOffset);
    exact.setEnd(endNode, endNode.nodeType === Node.TEXT_NODE ? Math.min(endOffset, endNode.textContent.length) : endOffset);

    const nodes = [];
    const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);

    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.textContent) continue;
      if (!exact.intersectsNode(node)) continue;

      // 画像の説明や表の中は、その中だけを選んだときだけ対象にする
      const block = node.parentElement.closest(BLOCK_SELECTOR);
      if (block && !block.contains(range.commonAncestorContainer)) continue;

      // 範囲の外側にはみ出していないか（端ちょうどの空の部分は除く）
      const nodeRange = document.createRange();
      nodeRange.selectNodeContents(node);
      if (exact.compareBoundaryPoints(Range.START_TO_END, nodeRange) <= 0) continue;
      if (exact.compareBoundaryPoints(Range.END_TO_START, nodeRange) >= 0) continue;

      nodes.push(node);
    }

    return nodes;
  }

  // 同じ大きさのとなり合った設定をまとめ、二重になった設定を片付ける
  function tidyFontSpansAround(area) {
    area.querySelectorAll("span").forEach(span => {
      if (!isFontSpan(span)) return;

      // 中身が「大きさの設定」1つだけなら、外側の設定は要らない
      if (span.childNodes.length === 1 && isFontSpan(span.firstChild)) {
        span.replaceWith(span.firstChild);
      }
    });

    area.querySelectorAll("span").forEach(span => {
      if (!span.isConnected || !isFontSpan(span)) return;

      let next = span.nextSibling;

      while (
        next && isFontSpan(next) &&
        next.getAttribute("style") === span.getAttribute("style")
      ) {
        span.append(...next.childNodes);
        next.remove();
        next = span.nextSibling;
      }
    });
  }

  function applyFontSize(area, scale) {
    const range = getEditorRange(area);

    if (!range) {
      alert("大きさを変えたい文字を選ぶか、入力したい位置をタップしてから押してください。");
      return;
    }

    const value = fontSizeValue(scale);
    const selection = window.getSelection();

    // 文字を選んでいない場合：これから入力する文字の大きさを変える
    if (range.collapsed) {
      const here = range.startContainer;
      const parent = here.nodeType === Node.TEXT_NODE ? here.parentElement : here;

      // 押したばかりでまだ何も入力していない場所なら、その設定を書き換える
      if (isFontSpan(parent) && parent.textContent.replace(/​/g, "") === "") {
        parent.style.fontSize = value;
        area.focus();
        return;
      }

      const span = document.createElement("span");
      span.style.fontSize = value;
      span.textContent = "​"; // 見えない文字（保存時に取り除く）
      range.insertNode(span);

      const newRange = document.createRange();
      newRange.setStart(span.firstChild, 1);
      newRange.collapse(true);
      selection.removeAllRanges();
      selection.addRange(newRange);
      area.focus();
      return;
    }

    // 文字を選んでいる場合：選んだ文字の大きさを変える
    const work = range.cloneRange();
    expandRangeToWikiLinks(work);

    const nodes = collectTextNodesInRange(area, work);

    if (nodes.length === 0) {
      alert("大きさを変えたい文字を選んでください。");
      return;
    }

    nodes.forEach(node => {
      const parent = node.parentElement;

      if (isFontSpan(parent) && parent.childNodes.length === 1) {
        // すでに大きさが付いている文字は、その設定を書き換える
        parent.style.fontSize = value;
      } else {
        const span = document.createElement("span");
        span.style.fontSize = value;
        node.replaceWith(span);
        span.appendChild(node);
      }
    });

    const first = nodes[0];
    const last = nodes[nodes.length - 1];

    tidyFontSpansAround(area);

    // 大きさを変えた文字を選んだままにする（続けて別の大きさを押せるように）
    if (first.isConnected && last.isConnected) {
      const newRange = document.createRange();
      newRange.setStart(first, 0);
      newRange.setEnd(last, last.textContent.length);
      selection.removeAllRanges();
      selection.addRange(newRange);
    }

    area.focus();
  }

  // 画像ファイルを読み込み、大きすぎる場合は自動で縮小する
  function readImageFile(file, maxSize = 1024) {
    return new Promise((resolve, reject) => {
      if (!file.type.startsWith("image/")) {
        reject(new Error("画像ファイルを選択してください。"));
        return;
      }

      const reader = new FileReader();
      reader.onerror = () => reject(new Error("画像を読み込めませんでした。"));

      reader.onload = () => {
        const dataUrl = reader.result;

        // GIF は動きが消えないように、そのまま使う
        if (file.type === "image/gif") {
          if (dataUrl.length > MAX_IMAGE_DATA_LENGTH) {
            reject(new Error("GIF画像は約650KB以下にしてください。"));
          } else {
            resolve(dataUrl);
          }
          return;
        }

        const image = new Image();

        image.onerror = () =>
          reject(new Error("この形式の画像は使えません。JPEGかPNGの画像を選んでください。"));

        image.onload = () => {
          const scale = Math.min(1, maxSize / Math.max(image.width, image.height));

          // 小さい画像はそのまま
          if (scale === 1 && file.size <= 300 * 1024) {
            resolve(dataUrl);
            return;
          }

          const canvas = document.createElement("canvas");
          canvas.width = Math.round(image.width * scale);
          canvas.height = Math.round(image.height * scale);

          const context = canvas.getContext("2d");
          const isPng = file.type === "image/png";

          if (!isPng) {
            context.fillStyle = "#ffffff";
            context.fillRect(0, 0, canvas.width, canvas.height);
          }

          context.drawImage(image, 0, 0, canvas.width, canvas.height);

          // PNG（透明部分あり）は WebP、それ以外は JPEG にして容量を減らす
          // 保存できる大きさを超える場合はさらに小さくする
          fitImageDataUrl(
            isPng
              ? canvas.toDataURL("image/webp", 0.9)
              : canvas.toDataURL("image/jpeg", 0.8)
          ).then(resolve, reject);
        };

        image.src = dataUrl;
      };

      reader.readAsDataURL(file);
    });
  }

  // 画像（figure）を編集できる状態に整える
  // 以前の形式で保存された画像もここで新しい形式に直す
  function prepareFigure(figure) {
    const image = figure.querySelector("img");

    figure.classList.add("wiki-image");
    figure.contentEditable = "false";

    if (!figure.dataset.align) {
      figure.dataset.align = "center";
    }

    figure.querySelectorAll(".image-width-control").forEach(control => {
      control.remove();
    });

    if (image) {
      if (!figure.style.width) {
        figure.style.width = image.style.width || "100%";
      }
      image.removeAttribute("style");
    }

    figure.style.margin = "";

    let caption = figure.querySelector("figcaption");

    if (!caption) {
      caption = document.createElement("figcaption");
      if (image && image.alt) caption.textContent = image.alt;
      figure.appendChild(caption);
    }

    if (caption.textContent.trim() === DEFAULT_CAPTION) {
      caption.textContent = "";
    }

    caption.contentEditable = "true";
    caption.dataset.placeholder = "画像の説明（任意）";
  }

  // 画像の後ろに文字を入力できる場所を作る
  function ensureEditableAfter(figure) {
    if (!figure.nextSibling) {
      const line = document.createElement("div");
      line.appendChild(document.createElement("br"));
      figure.after(line);
    }
  }

  // 読み込んだ本文の画像を編集できる状態にする
  function prepareEditorContent(area) {
    area.querySelectorAll("img").forEach(image => {
      if (!image.closest("figure")) {
        const figure = document.createElement("figure");
        image.replaceWith(figure);
        figure.appendChild(image);
      }
    });

    area.querySelectorAll("figure").forEach(figure => {
      prepareFigure(figure);
      ensureEditableAfter(figure);
    });

    area.querySelectorAll(".wiki-infobox").forEach(box => {
      prepareInfobox(box);
      ensureEditableAfter(box);
    });

    // 前に残ってしまった空の文字の大きさの設定を片付ける
    tidyFontSpans(area);

    // 保存してある画像を読み込む
    loadImagesIn(area);
  }

  // まだアップロードしていない画像（新しく入れた画像）をアップロードする
  async function uploadPendingImages(area) {
    for (const image of area.querySelectorAll('img[src^="data:"]')) {
      if (image.dataset.imageId) continue;
      const data = await fitImageDataUrl(image.getAttribute("src"));
      image.dataset.imageId = await store.uploadImage(data);
    }
  }

  // 情報テンプレート（表）の1行を作る
  function createEditableInfoRow(label = "", value = "") {
    const row = createInfoRow(label, value);
    prepareInfoRow(row);
    return row;
  }

  function prepareInfoRow(row) {
    const heading = row.querySelector("th");
    const cell = row.querySelector("td");

    heading.contentEditable = "true";
    heading.dataset.placeholder = "項目名";
    cell.contentEditable = "true";
    cell.dataset.placeholder = "内容";
  }

  // 情報テンプレート（表）を編集できる状態に整える
  function prepareInfobox(box) {
    box.classList.add("wiki-infobox");
    box.contentEditable = "false";

    if (!box.dataset.align) box.dataset.align = "right";
    if (!box.style.width) box.style.width = "50%";

    let title = box.querySelector(".wiki-infobox-title");

    if (!title) {
      title = document.createElement("div");
      title.className = "wiki-infobox-title";
      box.prepend(title);
    }

    title.contentEditable = "true";
    title.dataset.placeholder = "表のタイトル（任意）";

    let body = box.querySelector("tbody");

    if (!body) {
      const table = document.createElement("table");
      body = document.createElement("tbody");
      table.appendChild(body);
      box.appendChild(table);
    }

    body.querySelectorAll("tr").forEach(prepareInfoRow);

    if (body.rows.length === 0) {
      body.appendChild(createEditableInfoRow());
    }
  }

  // カーソルが [[ ]] の途中にあれば、]] の後ろに動かす
  // （リンクの文字が画像で分断されないようにするため）
  function moveRangeOutOfWikiLink(range) {
    const node = range.startContainer;
    if (node.nodeType !== Node.TEXT_NODE) return;

    const text = node.textContent;
    const offset = range.startOffset;
    const before = text.slice(0, offset);

    if (before.lastIndexOf("[[") <= before.lastIndexOf("]]")) return;

    const closeIndex = text.indexOf("]]", offset);
    if (closeIndex === -1) return;

    range.setStart(node, closeIndex + 2);
    range.collapse(true);
  }

  // カーソル位置に画像を入れる
  function insertImage(area, src) {
    const figure = document.createElement("figure");
    figure.dataset.align = "center";
    figure.style.width = "60%";

    const image = document.createElement("img");
    image.src = src;
    image.alt = "";
    figure.appendChild(image);

    prepareFigure(figure);
    insertBlock(area, figure);
  }

  // カーソル位置に情報テンプレート（表）を入れる
  function insertInfobox(area) {
    const box = document.createElement("div");
    box.dataset.align = "right";
    box.style.width = "50%";

    prepareInfobox(box);
    insertBlock(area, box);

    // すぐに1つめの項目名を入力できるようにする
    box.querySelector("th").focus();
  }

  // 画像・表をカーソル位置に入れる
  function insertBlock(area, block) {
    const range = getEditorRange(area);

    if (range) {
      const insideBlock = closestBlock(range.startContainer, area);

      if (insideBlock) {
        insideBlock.after(block);
      } else {
        range.deleteContents();
        moveRangeOutOfWikiLink(range);
        range.insertNode(block);
      }
    } else {
      area.appendChild(block);
    }

    ensureEditableAfter(block);
    selectBlock(block);
    block.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  // 編集欄にツールバーを付ける
  function setupRichEditor(editor) {
    const area = editor.querySelector(".rich-editor");
    const toolbar = editor.querySelector(".editor-toolbar");
    const fileInput = editor.querySelector(".image-file-input");

    toolbar.innerHTML = "";

    const sizeGroup = document.createElement("div");
    sizeGroup.className = "toolbar-group";

    FONT_SIZES.forEach(size => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "font-size-button";
      button.textContent = size.label;
      button.title = "文字の大きさ：" + size.label;
      button.style.fontSize = Math.round(12 + (size.scale - 1) * 5) + "px";

      keepSelectionOnPress(button);
      button.addEventListener("click", () => applyFontSize(area, size.scale));

      sizeGroup.appendChild(button);
    });

    const imageButton = document.createElement("button");
    imageButton.type = "button";
    imageButton.className = "insert-image-button";
    imageButton.textContent = "＋画像";
    keepSelectionOnPress(imageButton);

    imageButton.addEventListener("click", () => {
      fileInput.click();
    });

    fileInput.addEventListener("change", async () => {
      const file = fileInput.files[0];
      fileInput.value = "";
      if (!file) return;

      try {
        insertImage(area, await readImageFile(file));
      } catch (error) {
        alert(error.message);
      }
    });

    const tableButton = document.createElement("button");
    tableButton.type = "button";
    tableButton.className = "insert-table-button";
    tableButton.textContent = "＋表";
    tableButton.title = "情報テンプレート（表）を入れる";
    keepSelectionOnPress(tableButton);

    tableButton.addEventListener("click", () => {
      insertInfobox(area);
    });

    const insertGroup = document.createElement("div");
    insertGroup.className = "toolbar-group";
    insertGroup.append(imageButton, tableButton);

    toolbar.append(sizeGroup, insertGroup);
  }


  // ==============================
  // 画像・表の編集パネル（画像や表を押すと画面の下に出る）
  // ==============================

  let selectedBlock = null;
  let movingBlock = null;

  const blockPanel = document.createElement("div");
  blockPanel.className = "image-edit-panel";
  blockPanel.hidden = true;

  blockPanel.innerHTML = `
    <div class="panel-inner panel-main">
      <div class="panel-row">
        <span class="panel-label">配置</span>
        <div class="panel-buttons">
          <button type="button" data-align="left">左</button>
          <button type="button" data-align="center">中央</button>
          <button type="button" data-align="right">右</button>
        </div>
      </div>
      <div class="panel-row">
        <span class="panel-label">大きさ</span>
        <input type="range" class="panel-width" min="20" max="100" step="5">
        <span class="panel-width-value"></span>
      </div>
      <div class="panel-row panel-table-row">
        <span class="panel-label">項目</span>
        <div class="panel-buttons">
          <button type="button" class="panel-add-row">＋項目</button>
          <button type="button" class="panel-row-up" title="選んだ行を上へ">↑</button>
          <button type="button" class="panel-row-down" title="選んだ行を下へ">↓</button>
          <button type="button" class="panel-remove-row">行を削除</button>
        </div>
      </div>
      <div class="panel-row panel-actions">
        <button type="button" class="panel-move">移動</button>
        <button type="button" class="panel-delete">削除</button>
        <button type="button" class="panel-write-below">↓下に書く</button>
        <button type="button" class="panel-done">完了</button>
      </div>
    </div>
    <div class="panel-inner panel-moving">
      <span>移動先の文章をタップしてください</span>
      <button type="button" class="panel-cancel-move">やめる</button>
    </div>
  `;

  document.body.appendChild(blockPanel);

  const widthSlider = blockPanel.querySelector(".panel-width");
  const widthValue = blockPanel.querySelector(".panel-width-value");

  function getBlockWidth(figure) {
    return parseInt(figure.style.width, 10) || 100;
  }

  function setBlockWidth(figure, width) {
    figure.style.width = width + "%";
  }

  function updateBlockPanel() {
    if (!selectedBlock) return;

    blockPanel.querySelectorAll("[data-align]").forEach(button => {
      button.classList.toggle(
        "active",
        button.dataset.align === selectedBlock.dataset.align
      );
    });

    const width = getBlockWidth(selectedBlock);
    widthSlider.value = width;
    widthValue.textContent = width + "%";

    // 表のときだけ項目の追加・削除ボタンを出す
    blockPanel.classList.toggle(
      "is-table",
      selectedBlock.classList.contains("wiki-infobox")
    );
  }

  // 最後にタップした表の行を覚えておく（色を付けて分かるようにする）
  let lastFocusedRow = null;

  function markCurrentRow(row) {
    document.querySelectorAll(".wiki-infobox .is-current-row").forEach(item => {
      if (item !== row) item.classList.remove("is-current-row");
    });

    lastFocusedRow = row;
    if (row) row.classList.add("is-current-row");
  }

  document.addEventListener("focusin", event => {
    const row = event.target.closest && event.target.closest(".wiki-infobox tr");
    if (row) markCurrentRow(row);
  });

  // 選んだ行を上下に動かす
  function moveCurrentRow(direction) {
    if (!selectedBlock) return;

    const rows = [...selectedBlock.querySelectorAll("tbody tr")];
    const row = rows.includes(lastFocusedRow) ? lastFocusedRow : null;

    if (!row) {
      alert("動かしたい行（項目名か内容）をタップしてから押してください。");
      return;
    }

    if (direction < 0 && row.previousElementSibling) {
      row.previousElementSibling.before(row);
    } else if (direction > 0 && row.nextElementSibling) {
      row.nextElementSibling.after(row);
    }

    markCurrentRow(row);
  }

  function selectBlock(figure) {
    if (selectedBlock && selectedBlock !== figure) {
      selectedBlock.classList.remove("is-selected");
    }

    selectedBlock = figure;
    figure.classList.add("is-selected");

    blockPanel.hidden = false;
    document.body.classList.add("image-panel-open");
    updateBlockPanel();
  }

  function deselectBlock() {
    stopMoving();

    if (selectedBlock) {
      selectedBlock.classList.remove("is-selected");
    }

    selectedBlock = null;
    markCurrentRow(null);
    blockPanel.hidden = true;
    document.body.classList.remove("image-panel-open");
  }

  function startMoving() {
    movingBlock = selectedBlock;
    blockPanel.classList.add("moving");
    document.body.classList.add("image-moving");

    // 移動先を選んでいる間はキーボードが出ないようにする
    document.querySelectorAll(".rich-editor").forEach(area => {
      area.contentEditable = "false";
    });
  }

  function stopMoving() {
    movingBlock = null;
    blockPanel.classList.remove("moving");
    document.body.classList.remove("image-moving");

    document.querySelectorAll(".rich-editor").forEach(area => {
      area.contentEditable = "true";
    });
  }

  // タップした位置の文字の場所を取得する
  function getRangeFromPoint(x, y) {
    if (document.caretRangeFromPoint) {
      return document.caretRangeFromPoint(x, y);
    }

    if (document.caretPositionFromPoint) {
      const position = document.caretPositionFromPoint(x, y);
      if (!position) return null;

      const range = document.createRange();
      range.setStart(position.offsetNode, position.offset);
      range.collapse(true);
      return range;
    }

    return null;
  }

  blockPanel.querySelectorAll("[data-align]").forEach(button => {
    button.addEventListener("click", () => {
      if (!selectedBlock) return;

      selectedBlock.dataset.align = button.dataset.align;

      // 左右に寄せたときに大きすぎると文字が回り込めないので小さくする
      if (button.dataset.align !== "center" && getBlockWidth(selectedBlock) > 60) {
        setBlockWidth(selectedBlock, 45);
      }

      updateBlockPanel();
    });
  });

  widthSlider.addEventListener("input", () => {
    if (!selectedBlock) return;
    setBlockWidth(selectedBlock, widthSlider.value);
    updateBlockPanel();
  });

  blockPanel.querySelector(".panel-move").addEventListener("click", startMoving);
  blockPanel.querySelector(".panel-cancel-move").addEventListener("click", stopMoving);
  blockPanel.querySelector(".panel-done").addEventListener("click", deselectBlock);

  // 画像・表のすぐ下の行にカーソルを置いて、続きを書けるようにする
  function isEmptyLine(node) {
    if (!node) return false;
    if (node.nodeType === Node.TEXT_NODE) return !node.textContent.replace(/\u200B/g, "").trim();
    return node.nodeName === "DIV" && !node.textContent.replace(/\u200B/g, "").trim() &&
      !node.querySelector("img, " + BLOCK_SELECTOR);
  }

  function writeBelowBlock(block) {
    const area = block.closest(".rich-editor");
    let line = block.nextSibling;

    // すぐ下に空の行がなければ作る
    if (!isEmptyLine(line) || line.nodeType === Node.TEXT_NODE) {
      if (line && line.nodeType === Node.TEXT_NODE && isEmptyLine(line)) line.remove();
      line = document.createElement("div");
      line.appendChild(document.createElement("br"));
      block.after(line);
    }

    deselectBlock();
    area.focus();

    const range = document.createRange();
    range.setStart(line, 0);
    range.collapse(true);

    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);

    line.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  blockPanel.querySelector(".panel-write-below").addEventListener("click", () => {
    if (selectedBlock) writeBelowBlock(selectedBlock);
  });

  blockPanel.querySelector(".panel-add-row").addEventListener("click", () => {
    if (!selectedBlock) return;

    const body = selectedBlock.querySelector("tbody");
    const row = createEditableInfoRow();
    body.appendChild(row);
    row.querySelector("th").focus();
  });

  blockPanel.querySelector(".panel-row-up").addEventListener("click", () => moveCurrentRow(-1));
  blockPanel.querySelector(".panel-row-down").addEventListener("click", () => moveCurrentRow(1));

  blockPanel.querySelector(".panel-remove-row").addEventListener("click", () => {
    if (!selectedBlock) return;

    const rows = [...selectedBlock.querySelectorAll("tbody tr")];
    const row = rows.includes(lastFocusedRow) ? lastFocusedRow : rows[rows.length - 1];
    if (!row) return;

    const label = row.querySelector("th").textContent.trim();
    if (!confirm(label ? "「" + label + "」の行を削除しますか？" : "この行を削除しますか？")) return;

    if (rows.length === 1) {
      // 最後の1行は消さずに空にする
      row.querySelector("th").textContent = "";
      row.querySelector("td").textContent = "";
    } else {
      row.remove();
    }

    markCurrentRow(null);
  });

  blockPanel.querySelector(".panel-delete").addEventListener("click", () => {
    if (!selectedBlock) return;

    const isTable = selectedBlock.classList.contains("wiki-infobox");
    if (!confirm(isTable ? "この表を削除しますか？" : "この画像を削除しますか？")) return;

    const figure = selectedBlock;
    deselectBlock();
    figure.remove();
  });

  document.addEventListener("click", event => {
    if (blockPanel.contains(event.target)) return;

    // 移動先を選んでいるとき
    if (movingBlock) {
      const area = event.target.closest(".rich-editor");
      if (!area) return;

      event.preventDefault();

      const range = getRangeFromPoint(event.clientX, event.clientY);
      if (!range || !area.contains(range.startContainer)) return;

      const figure = movingBlock;
      const targetFigure = closestBlock(range.startContainer, area);

      stopMoving();

      if (targetFigure && targetFigure !== figure) {
        targetFigure.after(figure);
      } else if (!targetFigure) {
        moveRangeOutOfWikiLink(range);
        range.insertNode(figure);
      }

      ensureEditableAfter(figure);
      selectBlock(figure);
      figure.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }

    const block = event.target.closest(".rich-editor figure, .rich-editor .wiki-infobox");

    // 画像の説明を入力中は選択したままにする
    if (block && event.target.closest("figcaption")) return;

    if (block) {
      if (block !== selectedBlock) selectBlock(block);
    } else if (selectedBlock) {
      deselectBlock();
    }
  });

  setupRichEditor(document.querySelector(".intro-editor"));

  // 表のマスや画像の説明の中で「すべて選択」（Ctrl+A）をしたら、そのマスの文字だけを選ぶ
  // （本文全体が選ばれて、表ごと消えてしまうのを防ぐ）
  document.addEventListener("keydown", event => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "a") return;

    const box = event.target.closest &&
      event.target.closest(".wiki-infobox [contenteditable='true'], figcaption[contenteditable='true']");

    if (!box) return;

    event.preventDefault();

    const range = document.createRange();
    range.selectNodeContents(box);

    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });

  // 保存用のHTMLを作る（編集用の部品を取り除く）
  function getCleanEditorHtml(area) {
    const clone = area.cloneNode(true);

    joinWikiLinksSplitByImages(clone);

    clone.querySelectorAll(".image-width-control").forEach(control => {
      control.remove();
    });

    clone.querySelectorAll("figure").forEach(figure => {
      figure.removeAttribute("contenteditable");
      figure.classList.remove("is-selected");

      const image = figure.querySelector("img");
      const caption = figure.querySelector("figcaption");

      // アップロード済みの画像は id だけ保存する（画像そのものは別に保存してある）
      if (image && image.dataset.imageId) {
        image.removeAttribute("src");
      }

      if (caption) {
        caption.removeAttribute("contenteditable");
        caption.removeAttribute("data-placeholder");

        const text = caption.textContent.trim();
        if (image) image.alt = text;

        // 説明が空なら説明欄は保存しない
        if (!text) caption.remove();
      }
    });

    clone.querySelectorAll(".wiki-infobox").forEach(box => {
      box.removeAttribute("contenteditable");
      box.classList.remove("is-selected");

      box.querySelectorAll("[contenteditable], [data-placeholder]").forEach(element => {
        element.removeAttribute("contenteditable");
        element.removeAttribute("data-placeholder");
      });

      // 項目名も内容も空の行は保存しない
      box.querySelectorAll("tr").forEach(row => {
        if (!row.textContent.replace(/\u200B/g, "").trim()) row.remove();
      });

      const title = box.querySelector(".wiki-infobox-title");
      if (title && !title.textContent.trim()) title.remove();

      // 何も入っていない表は保存しない
      if (!box.textContent.replace(/\u200B/g, "").trim()) box.remove();
    });

    // 文字の大きさ変更で使った見えない文字を取り除く
    const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);

    while (walker.nextNode()) {
      const node = walker.currentNode;
      node.textContent = node.textContent.replace(/\u200B/g, "");
    }

    tidyFontSpans(clone);

    // 表の「選んでいる行」の色は保存しない
    clone.querySelectorAll(".is-current-row").forEach(row => row.classList.remove("is-current-row"));
    clone.querySelectorAll("[class='']").forEach(element => element.removeAttribute("class"));

    return clone.innerHTML;
  }

  // 編集欄の文字（見えない文字を除く）
  function getEditorText(area) {
    return area.innerText.replace(/\u200B/g, "").trim();
  }


  // ==============================
  // 見出し
  // ==============================

  function addSectionEditor(section) {
    const editor = document.createElement("div");
    editor.className = "article-section-editor";

    editor.innerHTML = `
      <div class="section-editor-header">
        <label>見出し名</label>
        <div class="section-editor-buttons">
          <button type="button" class="move-section-up" title="この見出しを上へ移動">↑</button>
          <button type="button" class="move-section-down" title="この見出しを下へ移動">↓</button>
          <button type="button" class="remove-section-button" title="この見出しを削除">削除</button>
        </div>
      </div>
      <input type="text" class="section-title" placeholder="例：歴史">

      <label>文章</label>
      <div class="editor-toolbar"></div>

      <div
        class="rich-editor"
        contenteditable="true"
        data-placeholder="ここに文章を入力してください。入れたい位置をタップしてから「＋画像」「＋表」を押すと、そこに入ります。"
      ></div>

      <input type="file" class="image-file-input" accept="image/*" hidden>
    `;

    sectionsContainer.appendChild(editor);
    setupRichEditor(editor);

    if (section) {
      editor.querySelector(".section-title").value = section.title || "";

      const area = editor.querySelector(".rich-editor");

      if (section.html) {
        area.innerHTML = section.html;
      } else {
        area.textContent = section.text || "";
      }

      // 以前の形式の情報テンプレートは、本文の最後に表として移す
      const oldInfobox = (section.infobox || []).filter(item => item.label && item.value);

      if (oldInfobox.length > 0) {
        area.appendChild(createInfoboxElement(oldInfobox));
      }

      prepareEditorContent(area);
    }

    return editor;
  }

  // 見出しの移動・削除ボタン
  sectionsContainer.addEventListener("click", event => {
    const moveUp = event.target.closest(".move-section-up");
    const moveDown = event.target.closest(".move-section-down");

    if (moveUp || moveDown) {
      (moveUp || moveDown).blur();
      const editor = event.target.closest(".article-section-editor");
      const neighbor = moveUp
        ? editor.previousElementSibling
        : editor.nextElementSibling;

      if (!neighbor) return; // いちばん上（下）なのでこれ以上動かせない

      if (moveUp) {
        neighbor.before(editor);
      } else {
        neighbor.after(editor);
      }

      // 動かした見出しが分かるように、少し光らせて画面の中に表示する
      editor.classList.remove("just-moved");
      void editor.offsetWidth;
      editor.classList.add("just-moved");
      editor.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }

    const removeSectionButton = event.target.closest(".remove-section-button");

    if (removeSectionButton) {
      const editor = removeSectionButton.closest(".article-section-editor");
      const sectionName =
        editor.querySelector(".section-title").value.trim();

      const confirmText = sectionName
        ? "見出し「" + sectionName + "」と本文を削除しますか？"
        : "この見出しを削除しますか？";

      if (!confirm(confirmText)) {
        return;
      }

      editor.remove();
    }
  });

  addSectionButton.addEventListener("click", () => {
    addSectionEditor().querySelector(".section-title").focus();
  });


  // ==============================
  // 編集モード：既存の記事を読み込む
  // ==============================

  if (editTitle && !articleToEdit) {
    alert("編集する記事が見つかりません。新しい記事として作成します。");
  }

  // 記事の内容を入力欄に入れる（編集するとき・コピーするとき）
  function fillForm(source) {
    titleInput.value = source.title || "";
    readingInput.value = source.reading || "";
    overviewInput.value = source.overview || "";
    parentInput.value = source.parent || "";

    if (source.mainImageId) {
      mainImageId = source.mainImageId;
      store.getImage(mainImageId).then(src => {
        if (src && mainImageId === source.mainImageId) showMainImagePreview(src);
      });
    } else if (source.mainImage) {
      showMainImage(source.mainImage);
    }

    if (source.introHtml !== undefined) {
      introArea.innerHTML = source.introHtml;
    } else {
      introArea.textContent = source.intro || source.body || "";
    }

    // 以前の形式の情報テンプレート（記事全体）は、導入文の先頭に表として移す
    const oldInfobox = (source.infobox || []).filter(item => item.label && item.value);

    if (oldInfobox.length > 0) {
      introArea.prepend(createInfoboxElement(oldInfobox, { title: source.title }));
    }

    prepareEditorContent(introArea);

    (source.sections || []).forEach(section => {
      addSectionEditor(section);
    });

    if (source.sections === undefined || source.sections.length === 0) {
      addSectionEditor();
    }
  }

  if (copyTitle && !articleToCopy && !editTitle) {
    alert("コピーする記事が見つかりません。新しい記事として作成します。");
  }

  if (articleToCopy) {
    fillForm(articleToCopy);

    // タイトルと読み方は新しい記事用に空にする
    titleInput.value = "";
    readingInput.value = "";
    titleInput.placeholder = "新しい記事のタイトル（「" + articleToCopy.title + "」とは別の名前）";

    // 画像はコピーとして保存し直す（元の記事を消しても、こちらの画像が消えないように）
    copyReady = (async () => {
      for (const image of createForm.querySelectorAll(".rich-editor img[data-image-id]")) {
        const id = image.dataset.imageId;
        image.removeAttribute("data-image-id");
        const src = await store.getImage(id);
        if (src) image.src = src;
      }

      if (articleToCopy.mainImageId) {
        const src = await store.getImage(articleToCopy.mainImageId);
        if (src) showMainImage(src);
      }
    })();
  }

  if (articleToEdit) {
    heading.textContent = articleToEdit.draft ? "下書きを編集" : "記事を編集";
    document.title = "記事を編集 - 奴らWiki";

    fillForm(articleToEdit);

    // 公開済みの記事は「下書き保存」を出さない（下書きに戻ってしまうため）
    if (articleToEdit.draft) {
      submitButton.textContent = "公開する";
    } else {
      submitButton.textContent = "変更を保存";
      saveDraftButton.hidden = true;
    }

    if (urlParams.get("saved") === "draft") {
      showMessage("下書きを保存しました。", false);
    }

  } else if (!articleToCopy) {
    // 新しい記事：見出しを1つ用意する
    addSectionEditor();
  }


  // ==============================
  // 入力内容をまとめる
  // ==============================

  function collectFormData(isDraft) {
    const originalTitle = articleToEdit ? articleToEdit.title : null;
    const title = titleInput.value.trim();

    if (!title) {
      return { error: "タイトルを入力してください。", focus: titleInput };
    }

    if (/[\[\]|]/.test(title)) {
      return {
        error: "タイトルに [ ] | の記号は使えません。",
        focus: titleInput
      };
    }

    const duplicate = loadArticles().some(
      article => article.title === title && article.title !== originalTitle
    );

    if (articles[title] || duplicate) {
      return {
        error: "同じタイトルの記事がすでに存在します。",
        focus: titleInput
      };
    }

    if ([...overviewInput.value.trim()].length > 30) {
      return {
        error: "概要は30字以内にしてください。",
        focus: overviewInput
      };
    }

    const parent = parentInput.value.trim();

    if (parent === title) {
      return {
        error: "親記事に自分自身は指定できません。",
        focus: parentInput
      };
    }

    // 見出し
    const editors = [
      ...sectionsContainer.querySelectorAll(".article-section-editor")
    ];

    const sections = [];

    for (const editor of editors) {
      const titleField = editor.querySelector(".section-title");
      const sectionTitle = titleField.value.trim();
      const area = editor.querySelector(".rich-editor");
      const text = getEditorText(area);
      const hasBody = text || area.querySelector("img");

      if (isDraft) {
        // 下書きでは、まったく空の見出しだけ保存しない
        if (!sectionTitle && !hasBody) {
          continue;
        }
      } else if (!sectionTitle || !hasBody) {
        return {
          error:
            "すべての見出しに見出し名と本文を入力してください。" +
            "（使わない見出しは「この見出しを削除」で消せます）",
          focus: sectionTitle ? area : titleField
        };
      }

      sections.push({
        id: "section-" + (sections.length + 1),
        title: sectionTitle,
        html: getCleanEditorHtml(area),
        text
      });
    }

    if (!isDraft && sections.length === 0) {
      return { error: "見出しを1つ以上作成してください。" };
    }

    // 一覧や検索結果の説明に使う文（表や画像の説明は入れない）
    const introClone = introArea.cloneNode(true);
    introClone.querySelectorAll(BLOCK_SELECTOR).forEach(block => block.remove());
    const introText = introClone.textContent.replace(/\u200B/g, "").replace(/\s+/g, " ").trim();

    return {
      article: {
        title,
        reading: readingInput.value.trim(),
        category: categoryInput.value,
        overview: overviewInput.value.trim(),
        parent,
        infobox: [], // 情報テンプレートは本文の中に入れるようになったため空にする
        mainImageId,
        mainImage: undefined, // 以前の形式の画像は使わない
        body: introText,
        intro: introText,
        introHtml: getCleanEditorHtml(introArea),
        sections
      }
    };
  }

  // タイトルを変えたとき、他の記事のリンクや親記事も新しいタイトルにする
  function renameReferences(list, oldTitle, newTitle) {
    const before = list.map(article => JSON.stringify(article));
    const pattern = createLinkPattern(oldTitle, "g");
    const replaceLinks = text =>
      typeof text === "string"
        ? text.replace(pattern, (match, label) => "[[" + newTitle + (label || "") + "]]")
        : text;

    list.forEach(article => {
      if (article.parent === oldTitle) {
        article.parent = newTitle;
      }

      article.introHtml = replaceLinks(article.introHtml);
      article.intro = replaceLinks(article.intro);
      article.body = replaceLinks(article.body);
      article.overview = replaceLinks(article.overview);

      (article.infobox || []).forEach(item => {
        item.value = replaceLinks(item.value);
      });

      (article.sections || []).forEach(section => {
        section.html = replaceLinks(section.html);
        section.text = replaceLinks(section.text);

        (section.infobox || []).forEach(item => {
          item.value = replaceLinks(item.value);
        });
      });
    });

    // 中身が変わった記事だけ返す
    return list.filter((article, index) => JSON.stringify(article) !== before[index]);
  }


  // ==============================
  // 保存
  // ==============================

  let saving = false;

  function setSaving(value) {
    saving = value;
    submitButton.disabled = value;
    saveDraftButton.disabled = value;
  }

  async function saveFromForm(isDraft) {
    if (saving) return;

    // まず入力内容を確認する
    const check = collectFormData(isDraft);

    if (check.error) {
      showMessage(check.error, true);
      if (check.focus) check.focus.focus();
      return;
    }

    setSaving(true);
    showMessage("保存しています…", false);

    let data;

    try {
      await copyReady;

      // 新しく入れた画像をアップロードする
      for (const area of createForm.querySelectorAll(".rich-editor")) {
        await uploadPendingImages(area);
      }

      if (mainImageData) {
        mainImageId = await store.uploadImage(await fitImageDataUrl(mainImageData));
        mainImageData = "";
      }

      const result = collectFormData(isDraft);
      const now = Date.now();
      data = { ...result.article, draft: isDraft, updatedAt: now };

      if (articleToEdit) {
        // 編集中の記事を上書き
        const updated = { ...articleToEdit, ...data };
        await store.updateArticle(updated);

        // タイトルを変えたら、他の記事のリンクも直す
        if (data.title !== articleToEdit.title) {
          const others = loadArticles().filter(article => article.id !== articleToEdit.id);
          const changed = renameReferences(others, articleToEdit.title, data.title);

          if (changed.length > 0) {
            await store.updateArticles(changed);
          }
        }

        // 使わなくなった画像を消す
        const usedIds = collectImageIds(updated);
        const unusedIds = [...collectImageIds(articleToEdit)].filter(id => !usedIds.has(id));

        if (unusedIds.length > 0) {
          await store.deleteImages(unusedIds).catch(() => {});
        }
      } else {
        // 新しい記事
        data.createdAt = now;
        await store.createArticle(data);
      }
    } catch (error) {
      showMessage("保存できませんでした：" + error.message, true);
      setSaving(false);
      return;
    }

    markDataChanged();

    if (isDraft) {
      // 下書きを保存したらメインページに戻る
      setNextNotice(
        "下書き「" + data.title + "」を保存しました。続きは下の「下書き」から書けます。"
      );
      leaveAfterSave("index.html");
    } else {
      leaveAfterSave(
        articleUrl(data.title),
        articleToEdit ? articleUrl(articleToEdit.title) : null
      );
    }
  }

  createForm.addEventListener("submit", event => {
    event.preventDefault();
    saveFromForm(false);
  });

  saveDraftButton.addEventListener("click", () => {
    saveFromForm(true);
  });
}


// ==============================
// 戻ってきたときに、前に見ていた状態に戻す
// （スクロール位置・開いていた見出し・検索していた言葉）
// ==============================

const pageStateKey = "yatsuraWikiPageState:" + location.pathname + location.search;

// スクロール位置はこのプログラムで戻す（記事を読み込んでから戻すため）
if ("scrollRestoration" in history) {
  history.scrollRestoration = "manual";
}

function savePageState() {
  const state = {
    scrollY: window.scrollY,
    open: [...document.querySelectorAll("details.wiki-section[open]")].map(item => item.id),
    search: searchPageInput ? searchPageInput.value : null
  };

  try {
    sessionStorage.setItem(pageStateKey, JSON.stringify(state));
  } catch (error) {
    // 保存できなくても困らない
  }
}

window.addEventListener("pagehide", savePageState);

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") savePageState();
});

function restorePageState() {
  let state = null;

  try {
    state = JSON.parse(sessionStorage.getItem(pageStateKey) || "null");
  } catch (error) {
    state = null;
  }

  if (!state) return;

  // 開いていた見出しを開く
  (state.open || []).forEach(id => {
    const section = document.getElementById(id);
    if (section && section.tagName === "DETAILS") section.open = true;
  });

  // 検索していた言葉と結果を戻す（キーボードは出さない）
  if (searchPageInput && state.search && !searchPageInput.value) {
    searchPageInput.value = state.search;
    searchPageInput.dispatchEvent(new Event("input"));
    searchPageInput.blur();
  }

  // スクロール位置を戻す
  // 画像が読み込まれると高さが変わるので、少しあとにもう一度合わせる（自分で動かしたらやめる）
  const scrollY = state.scrollY || 0;
  let touched = false;
  const stop = () => {
    touched = true;
  };

  window.addEventListener("touchstart", stop, { once: true, passive: true });
  window.addEventListener("wheel", stop, { once: true, passive: true });

  window.scrollTo(0, scrollY);

  [200, 700, 1500].forEach(delay => {
    setTimeout(() => {
      if (!touched) window.scrollTo(0, scrollY);
    }, delay);
  });
}

let restoreRequested = false;

try {
  restoreRequested = sessionStorage.getItem("yatsuraWikiRestore") === "1";
  sessionStorage.removeItem("yatsuraWikiRestore");
} catch (error) {
  restoreRequested = false;
}

const navigationEntry = performance.getEntriesByType
  ? performance.getEntriesByType("navigation")[0]
  : null;

if (restoreRequested || (navigationEntry && navigationEntry.type === "back_forward")) {
  restorePageState();
}
