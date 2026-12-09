import React, { useEffect, useRef, useState } from "react";
import { Document, Page } from "react-pdf/dist/esm/entry.webpack5";
import "react-pdf/dist/esm/Page/AnnotationLayer.css";

const statusStyle = {
  padding: "24px",
  textAlign: "center",
  fontSize: "11px",
  fontFamily: "Tahoma, sans-serif",
  color: "#555",
};

/**
 * Renders the resume page(s) with no browser PDF-viewer chrome, scaled to
 * fill the available width. Re-measures when the window is resized.
 */
function ResumePdf({ file }) {
  const measureRef = useRef(null);
  const [width, setWidth] = useState(0);
  const [numPages, setNumPages] = useState(0);

  useEffect(() => {
    const el = measureRef.current;
    if (!el) return undefined;
    let frame = 0;
    const observer = new ResizeObserver(([entry]) => {
      // Defer to the next frame: setting the width synchronously inside the
      // observer callback re-triggers it and throws "ResizeObserver loop" errors.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // Round to 10px steps so dragging the window edge doesn't re-render every pixel
        setWidth(Math.floor(entry.contentRect.width / 10) * 10);
      });
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  return (
    <div ref={measureRef} style={{ width: "100%" }}>
      {width > 0 && (
        <Document
          file={file}
          onLoadSuccess={({ numPages: n }) => setNumPages(n)}
          externalLinkTarget="_blank"
          loading={<div style={statusStyle}>Opening document...</div>}
          error={
            <div style={statusStyle}>
              Couldn't display the resume here.{" "}
              <a href={file} target="_blank" rel="noreferrer" style={{ color: "#0000cc" }}>
                Open the PDF directly
              </a>
              .
            </div>
          }
        >
          {Array.from({ length: numPages }, (_, i) => (
            <div
              key={i}
              style={{
                display: "flex",
                justifyContent: "center",
                marginBottom: i === numPages - 1 ? 0 : "10px",
              }}
            >
              <div style={{ boxShadow: "0 1px 4px rgba(0,0,0,0.35)", background: "#fff" }}>
                <Page pageNumber={i + 1} width={width} />
              </div>
            </div>
          ))}
        </Document>
      )}
    </div>
  );
}

export default ResumePdf;
