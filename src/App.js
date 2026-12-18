import React, { useState, useCallback, useEffect, useRef, Suspense, lazy } from "react";
import Boot from "./components/XP/Boot";
import Login from "./components/XP/Login";
import Desktop from "./components/XP/Desktop";
import Taskbar from "./components/XP/Taskbar";
import Window from "./components/XP/Window";
import MobileShell from "./components/XP/MobileShell";
import AboutApp from "./components/XP/Apps/AboutApp";
import ProjectsApp from "./components/XP/Apps/ProjectsApp";
import ResumeApp from "./components/XP/Apps/ResumeApp";
import CmdApp from "./components/XP/Apps/CmdApp";
import PicturesApp from "./components/XP/Apps/PicturesApp";
import ContactApp from "./components/XP/Apps/ContactApp";
import iconMyComputer from "./Assets/icons/My Computer.png";
import iconFolder from "./Assets/icons/My Documents.png";
import iconFile from "./Assets/icons/Wordpad.png";
import iconServer from "./Assets/icons/Command Prompt.png";
import iconCamera from "./Assets/icons/My Pictures.png";
import iconPhone from "./Assets/icons/Email.png";
import iconBlog from "./Assets/icons/Quantum Blog.png";
import QuantumDive, { shouldAnimateDive } from "./blog/QuantumDive";
import useIsMobile from "./hooks/useIsMobile";
import { track, trackPageView } from "./analytics";
import "./App.css";

const APP_DEFS = [
  {
    id: "about",
    label: "My Computer",
    icon: iconMyComputer,
    component: AboutApp,
    defaultSize: { width: 520, height: 500 },
    defaultPosition: { x: 120, y: 40 },
    startMenu: "left",
    desktop: true,
  },
  {
    id: "projects",
    label: "My Documents",
    icon: iconFolder,
    component: ProjectsApp,
    defaultSize: { width: 560, height: 400 },
    startMenu: "left",
    desktop: true,
  },
  {
    id: "resume",
    label: "My Resume",
    icon: iconFile,
    component: ResumeApp,
    defaultSize: { width: 740, height: 1000 },
    defaultPosition: { x: 100, y: 0 },
    startMenu: "left",
    desktop: true,
  },
  {
    id: "cmd",
    label: "Command Prompt",
    icon: iconServer,
    component: CmdApp,
    defaultSize: { width: 560, height: 540 },
    defaultPosition: { x: 670, y: 60 },
    startMenu: "left",
    desktop: true,
  },
  {
    id: "pictures",
    label: "My Pictures",
    icon: iconCamera,
    component: PicturesApp,
    defaultSize: { width: 500, height: 360 },
    startMenu: "right",
    desktop: true,
  },
  {
    id: "contact",
    label: "Contact",
    icon: iconPhone,
    component: ContactApp,
    defaultSize: { width: 420, height: 420 },
    startMenu: "right",
    desktop: true,
  },
  {
    // Not a window: opens the full-page blog at #/blog.
    id: "blog",
    label: "Quantum Journal",
    icon: iconBlog,
    href: "#/blog",
    startMenu: "left",
    desktop: true,
  },
];

const initWindows = () => {
  const state = {};
  APP_DEFS.forEach((app) => {
    state[app.id] = { open: false, minimized: false, z: 0 };
  });
  return state;
};

// Hidden coding workspace at #/workspace. Lazy-loaded so the XP desktop
// never downloads the editor or Python runtime.
const Workspace = lazy(() => import("./workspace/Workspace"));
// Blog at #/blog, also lazy-loaded (Markdown + KaTeX stay out of the main bundle).
const Blog = lazy(() => import("./blog/Blog"));

function useHash() {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = () => {
      setHash(window.location.hash);
      // The initial page load is counted automatically; count arriving at the
      // workspace from the desktop (via the easter egg) as its own page view.
      if (/^#\/(workspace|blog)/.test(window.location.hash)) trackPageView();
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return hash;
}

function App() {
  const hash = useHash();
  const isMobile = useIsMobile();
  // Mobile users skip boot/login and land on the home screen directly.
  const [phase, setPhase] = useState(isMobile ? "desktop" : "boot");
  const [windows, setWindows] = useState(initWindows);
  const [zCounter, setZCounter] = useState(10);

  // If a viewer shrinks to mobile mid-boot or mid-login, skip them to desktop.
  // (Inverse not handled: widening back to desktop keeps you past the intro.)
  useEffect(() => {
    if (isMobile && phase !== "desktop") {
      setPhase("desktop");
    }
  }, [isMobile, phase]);

  // Per-window position overrides — populated when we auto-open My Computer
  // + Command Prompt so we can center them based on the live viewport size.
  const [windowPositions, setWindowPositions] = useState({});

  // Auto-open My Computer + Command Prompt the first time a desktop user
  // lands on the desktop. Mobile uses MobileShell and is unaffected.
  const autoOpenedRef = useRef(false);
  useEffect(() => {
    if (phase === "desktop" && !isMobile && !autoOpenedRef.current) {
      autoOpenedRef.current = true;

      // Compute centered positions for the pair (about | cmd)
      const aboutDef = APP_DEFS.find((a) => a.id === "about");
      const cmdDef   = APP_DEFS.find((a) => a.id === "cmd");
      const aboutW = aboutDef.defaultSize.width;
      const cmdW   = cmdDef.defaultSize.width;
      const aboutH = aboutDef.defaultSize.height;
      const cmdH   = cmdDef.defaultSize.height;
      const gap    = 30;
      const totalW = aboutW + gap + cmdW;
      const taskbarH = 40;

      const viewportW = window.innerWidth;
      const viewportH = window.innerHeight - taskbarH;
      const tallerH   = Math.max(aboutH, cmdH);

      const startX = Math.max(20, Math.round((viewportW - totalW) / 2));
      const startY = Math.max(20, Math.round((viewportH - tallerH) / 2));

      setWindowPositions({
        about: { x: startX,                     y: startY },
        cmd:   { x: startX + aboutW + gap,      y: startY + 20 },
      });

      setZCounter((z) => {
        const aboutZ = z + 1;
        const cmdZ = z + 2;
        setWindows((w) => ({
          ...w,
          about: { open: true, minimized: false, z: aboutZ },
          cmd:   { open: true, minimized: false, z: cmdZ },
        }));
        return cmdZ;
      });
    }
  }, [phase, isMobile]);

  // Start menu power options. Lock keeps the open windows and returns to the
  // login screen; Turn Off resets everything and replays the boot animation.
  const lock = useCallback(() => setPhase("login"), []);
  const turnOff = useCallback(() => {
    setWindows(initWindows());
    setWindowPositions({});
    autoOpenedRef.current = false;
    setPhase("boot");
  }, []);

  // Opening the Quantum Journal plays the dive into the quantum realm first.
  const [diving, setDiving] = useState(false);
  const launch = useCallback((href) => {
    if (href === "#/blog" && shouldAnimateDive()) setDiving(true);
    else window.location.hash = href;
  }, []);
  // The animation switches to the blog underneath itself, then fades away.
  const revealDive = useCallback(() => {
    window.location.hash = "#/blog";
  }, []);
  const finishDive = useCallback(() => setDiving(false), []);

  const bringToFront = useCallback((id) => {
    setZCounter((z) => {
      const next = z + 1;
      setWindows((w) => ({ ...w, [id]: { ...w[id], z: next } }));
      return next;
    });
  }, []);

  // Opened by the visitor (icons, Start menu, taskbar, in-app buttons).
  // The two windows auto-opened at login don't go through here, so they aren't counted.
  const openApp = useCallback((id) => {
    const app = APP_DEFS.find((a) => a.id === id);
    track(`open-${id}`, `Opened ${app ? app.label : id}`);
    if (app && app.href) {
      launch(app.href);
      return;
    }
    setZCounter((z) => {
      const next = z + 1;
      setWindows((w) => ({ ...w, [id]: { open: true, minimized: false, z: next } }));
      return next;
    });
  }, [launch]);

  const closeApp = useCallback((id) => {
    setWindows((w) => ({ ...w, [id]: { ...w[id], open: false } }));
  }, []);

  const toggleMinimize = useCallback((id) => {
    setWindows((w) => ({
      ...w,
      [id]: { ...w[id], minimized: !w[id].minimized },
    }));
  }, []);

  // Rendered at the same place in the tree whatever the route, so it keeps
  // running while the page underneath changes from the desktop to the blog.
  const dive = diving && <QuantumDive onReveal={revealDive} onDone={finishDive} />;

  if (hash.startsWith("#/workspace")) {
    return (
      <Suspense
        fallback={
          <div style={{ position: "fixed", inset: 0, background: "#1e1e1e", color: "#9d9d9d", padding: 16, fontFamily: "system-ui, sans-serif" }}>
            Loading workspace…
          </div>
        }
      >
        <Workspace />
      </Suspense>
    );
  }

  if (hash.startsWith("#/blog")) {
    return (
      <>
        <Suspense fallback={<div style={{ position: "fixed", inset: 0, background: "#05070d" }} />}>
          <Blog hash={hash} />
        </Suspense>
        {dive}
      </>
    );
  }

  if (phase === "boot") {
    return <Boot onComplete={() => setPhase("login")} />;
  }

  if (phase === "login") {
    return <Login onLogin={() => setPhase("desktop")} />;
  }

  if (isMobile) {
    return (
      <>
        <MobileShell apps={APP_DEFS} onLaunch={launch} />
        {dive}
      </>
    );
  }

  return (
    <>
    <div style={{ width: "100vw", height: "100vh", overflow: "hidden", position: "relative" }}>
      <Desktop apps={APP_DEFS} onOpen={openApp}>
        {APP_DEFS.map((app) => {
          const win = windows[app.id];
          if (!win.open || !app.component) return null;
          const AppComponent = app.component;
          return (
            <Window
              key={app.id}
              id={app.id}
              title={app.label}
              icon={app.icon}
              defaultSize={app.defaultSize}
              defaultPosition={windowPositions[app.id] || app.defaultPosition}
              isMinimized={win.minimized}
              zIndex={win.z}
              onClose={() => closeApp(app.id)}
              onMinimize={() => toggleMinimize(app.id)}
              onFocus={() => bringToFront(app.id)}
            >
              <AppComponent onOpenApp={openApp} />
            </Window>
          );
        })}
      </Desktop>

      <Taskbar
        apps={APP_DEFS}
        windows={windows}
        onOpen={openApp}
        onToggleMinimize={toggleMinimize}
        onFocus={bringToFront}
        onLock={lock}
        onTurnOff={turnOff}
      />
    </div>
    {dive}
    </>
  );
}

export default App;
