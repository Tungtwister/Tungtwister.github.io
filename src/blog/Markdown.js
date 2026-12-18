import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import "katex/dist/katex.min.css";

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Images in a post are relative to its folder (that's what nbconvert writes,
 * e.g. `post_files/post_3_0.png`). Resolve them against public/blog/<slug>/
 * and refuse anything that climbs out of it. Absolute https images are
 * allowed; any other scheme (or a protocol-relative //host URL) is dropped.
 */
function imageResolver(slug) {
  const base = new URL(`${process.env.PUBLIC_URL}/blog/${slug}/`, window.location.origin);
  return (src) => {
    if (!src) return "";
    if (SCHEME_RE.test(src) || src.startsWith("//") || src.startsWith("\\")) {
      return /^https:\/\//i.test(src) ? src : "";
    }
    const url = new URL(src, base);
    return url.origin === base.origin && url.pathname.startsWith(base.pathname) ? url.pathname : "";
  };
}

function Link({ href = "", children, node, ...rest }) {
  // react-markdown swaps unsafe URLs (javascript:, data:, ...) for
  // "javascript:void(0)"; render those as plain text instead of a dead link.
  if (!href || /^javascript:/i.test(href)) return <span>{children}</span>;
  const external = /^https?:\/\//i.test(href);
  return (
    <a href={href} {...rest} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
      {children}
    </a>
  );
}

// Wide tables (e.g. pandas output) scroll instead of breaking the layout.
function Table({ node, ...rest }) {
  return (
    <div className="qb-table-wrap">
      <table {...rest} />
    </div>
  );
}

function Image({ node, alt, src, ...rest }) {
  if (!src) return <span className="qb-muted">[image blocked{alt ? `: ${alt}` : ""}]</span>;
  return <img alt={alt || ""} src={src} loading="lazy" {...rest} />;
}

// A paragraph holding only an image becomes a captioned <figure>
// (alt text is the caption). Images mixed with text stay inline.
function Paragraph({ node, children, ...rest }) {
  const kids = (node?.children || []).filter((c) => !(c.type === "text" && !c.value.trim()));
  if (kids.length === 1 && kids[0].tagName === "img") {
    const alt = kids[0].properties?.alt;
    return (
      <figure className="qb-figure">
        {children}
        {alt && <figcaption>{alt}</figcaption>}
      </figure>
    );
  }
  return <p {...rest}>{children}</p>;
}

const components = { a: Link, p: Paragraph, img: Image, table: Table };

/**
 * Renders a post. Raw HTML in the Markdown is not rendered (react-markdown's
 * default), so a post or an exported notebook can't inject markup or script.
 */
export default function Markdown({ source, slug }) {
  return (
    <ReactMarkdown
      className="qb-prose"
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[
        [rehypeKatex, { throwOnError: false, trust: false, strict: "ignore" }],
        [rehypeHighlight, { detect: false, ignoreMissing: true }],
      ]}
      transformImageUri={imageResolver(slug)}
      components={components}
    >
      {source}
    </ReactMarkdown>
  );
}
