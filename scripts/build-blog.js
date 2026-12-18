#!/usr/bin/env node
/*
 * Builds the blog from blog/posts/<slug>/index.md into public/blog/:
 *
 *   public/blog/index.json        post list for the index page (newest first)
 *   public/blog/<slug>/post.md    post body (front matter stripped)
 *   public/blog/<slug>/...        images next to the post (png/jpg/gif/webp)
 *   public/blog/rss.xml           RSS 2.0 feed
 *
 * Runs automatically before `npm start` and `npm run build`.
 * public/blog/ is generated: edit blog/posts/ instead.
 *
 * Writing a post from a notebook:
 *   jupyter nbconvert --to markdown my-post.ipynb
 *   then move my-post.md -> blog/posts/<slug>/index.md, move my-post_files/
 *   into the same folder, and add the front matter block at the top.
 */
const fs = require("fs");
const path = require("path");
const matter = require("gray-matter");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "blog", "posts");
const OUT = path.join(ROOT, "public", "blog");
const SITE = "https://tungtwister.github.io";
const FEED_TITLE = "Austin Tung · Quantum Journal";
const FEED_DESC =
  "Personal notes from my journey in quantum computing.";

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TAG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// SVG is left out on purpose: served from this origin, a crafted SVG opened
// directly could run script. Matplotlib/nbconvert export PNG by default.
const ASSET_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const MAX_ASSET_BYTES = 5 * 1024 * 1024;

const errors = [];
const fail = (slug, msg) => errors.push(`  ${slug}: ${msg}`);

function toDateString(value) {
  // YAML turns an unquoted 2026-12-17 into a Date; accept both forms.
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  return typeof value === "string" ? value.trim() : "";
}

function readingMinutes(text) {
  const words = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\$\$[\s\S]*?\$\$/g, " ")
    .split(/\s+/)
    .filter(Boolean).length;
  return Math.max(1, Math.round(words / 220));
}

function xml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function copyAssets(fromDir, toDir, slug, rel = "") {
  for (const entry of fs.readdirSync(path.join(fromDir, rel), { withFileTypes: true })) {
    const relPath = path.join(rel, entry.name);
    if (entry.isDirectory()) {
      copyAssets(fromDir, toDir, slug, relPath);
      continue;
    }
    if (!entry.isFile() || entry.name === "index.md") continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!ASSET_EXT.has(ext)) {
      console.warn(`  [blog] ${slug}: skipped ${relPath} (only png/jpg/gif/webp are published)`);
      continue;
    }
    const size = fs.statSync(path.join(fromDir, relPath)).size;
    if (size > MAX_ASSET_BYTES) {
      fail(slug, `${relPath} is ${(size / 1048576).toFixed(1)} MB (max 5 MB)`);
      continue;
    }
    fs.mkdirSync(path.join(toDir, rel), { recursive: true });
    fs.copyFileSync(path.join(fromDir, relPath), path.join(toDir, relPath));
  }
}

function build() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });

  const slugs = fs.existsSync(SRC)
    ? fs.readdirSync(SRC, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    : [];

  const posts = [];
  for (const slug of slugs) {
    const file = path.join(SRC, slug, "index.md");
    if (!fs.existsSync(file)) continue;
    if (!SLUG_RE.test(slug)) {
      fail(slug, "folder name must be lowercase-words-with-dashes");
      continue;
    }

    const { data, content } = matter(fs.readFileSync(file, "utf8"));
    const title = typeof data.title === "string" ? data.title.trim() : "";
    const date = toDateString(data.date);
    const summary = typeof data.summary === "string" ? data.summary.trim() : "";
    const tags = Array.isArray(data.tags) ? data.tags.map((t) => String(t).trim().toLowerCase()) : [];

    if (!title) fail(slug, "missing `title`");
    if (!DATE_RE.test(date)) fail(slug, "`date` must be YYYY-MM-DD");
    const badTags = tags.filter((t) => !TAG_RE.test(t));
    if (badTags.length) fail(slug, `bad tag(s): ${badTags.join(", ")}`);
    if (data.draft === true) {
      console.log(`  [blog] ${slug}: draft, not published`);
      continue;
    }

    const dir = path.join(OUT, slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "post.md"), content.trimStart());
    copyAssets(path.join(SRC, slug), dir, slug);

    posts.push({ slug, title, date, summary, tags, minutes: readingMinutes(content) });
  }

  if (errors.length) {
    console.error(`[blog] Fix these posts in blog/posts/:\n${errors.join("\n")}`);
    process.exit(1);
  }

  posts.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.slug.localeCompare(b.slug)));
  fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ posts }, null, 2));

  const items = posts
    .map((p) => {
      const url = `${SITE}/#/blog/${p.slug}`;
      return [
        "    <item>",
        `      <title>${xml(p.title)}</title>`,
        `      <link>${xml(url)}</link>`,
        `      <guid isPermaLink="true">${xml(url)}</guid>`,
        `      <pubDate>${new Date(`${p.date}T12:00:00Z`).toUTCString()}</pubDate>`,
        p.summary ? `      <description>${xml(p.summary)}</description>` : null,
        ...p.tags.map((t) => `      <category>${xml(t)}</category>`),
        "    </item>",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");

  const lastBuild = posts[0] ? new Date(`${posts[0].date}T12:00:00Z`).toUTCString() : new Date(0).toUTCString();
  const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${xml(FEED_TITLE)}</title>
    <link>${SITE}/#/blog</link>
    <description>${xml(FEED_DESC)}</description>
    <language>en-us</language>
    <lastBuildDate>${lastBuild}</lastBuildDate>
    <atom:link href="${SITE}/blog/rss.xml" rel="self" type="application/rss+xml" />
${items}
  </channel>
</rss>
`;
  fs.writeFileSync(path.join(OUT, "rss.xml"), rss);
  console.log(`[blog] built ${posts.length} post(s) -> public/blog/`);
}

build();
