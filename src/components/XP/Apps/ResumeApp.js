import React, { Suspense, lazy } from "react";
import resumePdf from "../../../Assets/Austin_Tung_Resume.pdf";
import { track } from "../../../analytics";

// Loaded only when the resume window opens, so pdf.js doesn't weigh down the boot screen
const ResumePdf = lazy(() => import("./ResumePdf"));

function ResumeApp() {
  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", background: "#ece9d8" }}>
      <div style={{
        background: "#ece9d8", borderBottom: "1px solid #ccc",
        padding: "4px 8px", display: "flex", gap: "8px", alignItems: "center",
        flexShrink: 0,
      }}>
        <span style={{ fontSize: "11px", fontFamily: "Tahoma, sans-serif", color: "#555" }}>
          My Resume › Austin_Tung_Resume.pdf
        </span>
        <a
          href={resumePdf}
          download="Austin_Tung_Resume.pdf"
          onClick={() => track("resume-download", "Downloaded resume")}
          style={{
            marginLeft: "auto",
            fontSize: "11px", fontFamily: "Tahoma, sans-serif",
            background: "#ece9d8", border: "1px solid #aaa",
            borderRadius: "2px", padding: "2px 8px",
            textDecoration: "none", color: "#000",
          }}
        >
          💾 Save
        </a>
      </div>
      <div style={{
        flex: 1, overflow: "auto", background: "#808080", padding: "10px",
        // Reserve scrollbar space up front so the page width doesn't flip-flop
        // as the scrollbar appears/disappears
        scrollbarGutter: "stable",
      }}>
        <Suspense
          fallback={
            <div style={{ padding: "24px", textAlign: "center", fontSize: "11px", fontFamily: "Tahoma, sans-serif", color: "#fff" }}>
              Opening document...
            </div>
          }
        >
          <ResumePdf file={resumePdf} />
        </Suspense>
      </div>
    </div>
  );
}

export default ResumeApp;
