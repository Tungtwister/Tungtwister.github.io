import { useCallback, useEffect, useRef, useState } from "react";
import {
  APP_ID,
  MAX_USERS,
  MAX_RECEIVE_BYTES,
  LIMITS,
  randomSecret,
  inviteLink,
  cleanName,
  validateProfile,
  validateChat,
  validateQuestion,
  validateDataset,
  validateMirror,
  makeRateLimiter,
} from "./protocol";

/* ============================================================
 * Interview session: peer-to-peer rooms over WebRTC (Trystero)
 * ============================================================
 * Security model:
 *  - The invite holds a random room id and a 128-bit secret, both in the URL
 *    fragment. The secret encrypts all signaling (AES-GCM, PBKDF2-derived
 *    key), so relays and anyone without the link can't read handshakes or join.
 *  - The room id is self-certifying: it embeds the interviewer's public-key
 *    user id, and every participant verifies signatures against it. Only the
 *    real interviewer can send questions, datasets or end the session; the
 *    transport drops forged ones and this hook checks the role again.
 *  - After connecting, data goes browser to browser over encrypted WebRTC.
 *    Nothing is stored on a server.
 *  - Every message is size-capped, rate-limited and validated (protocol.js).
 *  - Candidates only send their work to the interviewer, never to other
 *    candidates, and only accept chat from the interviewer.
 *  - Waiting room: a new candidate gets nothing (question, tables, chat) and
 *    nothing of theirs is shown until the interviewer admits them. Removing
 *    someone bans their identity; if they come back with a new one they land
 *    in the waiting room again.
 */

const HOST_KEY = "workspace.interview.host"; // sessionStorage: lets the interviewer survive a refresh

const isAdmin = (roles) => Array.isArray(roles) && roles.includes("admin");
let messageSeq = 0;

export function useInterviewSession({ invite, onQuestion, onDataset }) {
  const [state, setState] = useState(() => ({
    role: invite ? "candidate" : null, // interviewer | candidate | null
    status: "idle", // idle | connecting | waiting | lobby | connected | ended | removed | error
    error: "",
    link: "",
    selfId: "",
    participants: [],
  }));
  const [messages, setMessages] = useState([]);
  const [mirrors, setMirrors] = useState({}); // interviewer: candidate userId -> latest snapshot
  const [snapshotWanted, setSnapshotWanted] = useState(0); // candidate: bump to resend everything

  const roomRef = useRef(null);
  const actionsRef = useRef(null);
  const handlersRef = useRef({ onQuestion, onDataset });
  handlersRef.current = { onQuestion, onDataset };

  const patch = useCallback((p) => setState((s) => ({ ...s, ...p })), []);

  const addMessage = useCallback((m) => {
    messageSeq += 1;
    setMessages((prev) => [...prev, { id: messageSeq, at: Date.now(), ...m }].slice(-LIMITS.messages));
  }, []);

  const teardown = useCallback(() => {
    const room = roomRef.current;
    roomRef.current = null;
    actionsRef.current = null;
    if (room) room.leave().catch(() => {});
  }, []);

  useEffect(() => teardown, [teardown]);

  const connect = useCallback(
    async ({ role, roomId, secret, name, admittedIds = [] }) => {
      teardown();
      patch({ role, status: "connecting", error: "", link: "" });
      setMessages([]);
      setMirrors({});

      // The connection library needs 2024-era browser features
      const supported =
        typeof Promise.withResolvers === "function" &&
        typeof Set.prototype.difference === "function" &&
        typeof AbortSignal.any === "function" &&
        typeof RTCPeerConnection === "function" &&
        window.isSecureContext;
      if (!supported) {
        patch({ status: "error", error: "Interview sessions need an up-to-date Chrome, Edge, Firefox or Safari." });
        return;
      }

      let room;
      try {
        const { joinRoom, roles } = await import(/* webpackChunkName: "trystero" */ "trystero");
        room = joinRoom(
          {
            appId: APP_ID,
            password: secret,
            maxUsers: MAX_USERS,
            maxReceiveBytes: MAX_RECEIVE_BYTES,
            // The interviewer keeps a key in this browser so a refresh rejoins the
            // same room as the same verified interviewer. Candidates get a
            // throwaway identity that's never stored.
            identity: role === "interviewer" ? "local" : "none",
            use: [role === "interviewer" ? roles({ selfAsAdmin: true }) : roles()],
          },
          roomId
        );
      } catch (e) {
        patch({ status: "error", error: `Couldn't start the session: ${e.message || e}` });
        return;
      }
      roomRef.current = room;
      const current = () => roomRef.current === room;

      const profile = room.makeUserState(
        "profile",
        { name: "" },
        { maxBytes: 512, validate: (next) => validateProfile(next) !== null }
      );
      // The initial value is only a local default; set() publishes our name
      profile.set({ name: cleanName(name) }).catch(() => {});
      const questionAct = room.makeAction("question", { roles: "admin" });
      const datasetAct = room.makeAction("dataset", { roles: "admin" });
      const endAct = room.makeAction("end", { roles: "admin" });
      const admitAct = room.makeAction("admit", { roles: "admin" });
      const chatAct = room.makeAction("chat");
      const mirrorAct = room.makeAction("mirror");

      // Interviewer: who has been let in (kept across a refresh). Candidate: whether we have been.
      const admitted = new Set(admittedIds);
      let selfAdmitted = false;
      const saveHost = () => {
        window.sessionStorage.setItem(
          HOST_KEY,
          JSON.stringify({ base: roomId, secret, name: cleanName(name), admitted: [...admitted] })
        );
      };

      // Refuse oversized payloads before they're even downloaded
      chatAct.onReceive(({ byteLength }) => byteLength <= 16 * 1024);
      questionAct.onReceive(({ byteLength }) => byteLength <= LIMITS.question + 1024);
      datasetAct.onReceive(({ byteLength }) => byteLength <= LIMITS.sql + 1024);
      endAct.onReceive(({ byteLength }) => byteLength <= 1024);
      admitAct.onReceive(({ byteLength }) => byteLength <= 1024);
      mirrorAct.onReceive(({ byteLength, roles: r }) => role === "interviewer" && !isAdmin(r) && byteLength <= MAX_RECEIVE_BYTES);

      const chatLimit = makeRateLimiter(5, 1);
      const mirrorLimit = makeRateLimiter(20, 8);
      const pushLimit = makeRateLimiter(5, 0.5);

      // Display names come only from what that user actually published.
      // Roles come from verified signatures, never from the name or profile.
      const nameOf = (userId) => {
        const verifiedInterviewer = isAdmin((room.getUsers()[userId] || {}).roles);
        const fallback = verifiedInterviewer ? "Interviewer" : "Candidate";
        if (!profile.has(userId)) return fallback;
        const name = cleanName((profile.get(userId) || {}).name);
        // Only the verified interviewer may look like one
        if (!verifiedInterviewer && /interview|host|admin|moderator/i.test(name)) return fallback;
        return name || fallback;
      };
      const adminPeers = () =>
        Object.entries(room.getPeers())
          .filter(([, p]) => isAdmin(p.roles))
          .map(([id]) => id);
      const peersOf = (userIds) => userIds.flatMap((uid) => (room.getUsers()[uid] || {}).peerIds || []);
      const admittedPeers = () => peersOf([...admitted]);

      const refreshParticipants = async () => {
        if (!current()) return;
        const self = await room.getSelf().catch(() => null);
        if (!current()) return;
        const users = room.getUsers();
        const list = Object.entries(users)
          .map(([userId, u]) => ({
            userId,
            name: nameOf(userId),
            role: isAdmin(u.roles) ? "interviewer" : "candidate",
            admitted: isAdmin(u.roles) || admitted.has(userId),
            self: false,
          }))
          // Candidates only see the interviewer, not other candidates
          .filter((p) => role === "interviewer" || p.role === "interviewer");
        if (self) {
          list.unshift({
            userId: self.userId,
            name: cleanName(name) || (role === "interviewer" ? "Interviewer" : "Candidate"),
            role,
            admitted: true,
            self: true,
          });
        }
        const interviewerHere = list.some((p) => !p.self && p.role === "interviewer");
        setState((s) => ({
          ...s,
          participants: list,
          selfId: self ? self.userId : s.selfId,
          status:
            ["ended", "removed", "error"].includes(s.status) ? s.status
            : role === "candidate" ? (!interviewerHere ? "waiting" : selfAdmitted ? "connected" : "lobby")
            : "connected",
        }));
      };

      profile.onChange(() => refreshParticipants());

      const knownInterviewer = { current: "" };
      room.onUserJoin(({ userId, roles: r }) => {
        if (isAdmin(r)) knownInterviewer.current = userId;
        refreshParticipants();
        if (role === "candidate" && isAdmin(r)) setSnapshotWanted((n) => n + 1);
        // Someone already admitted reconnected: let them straight back in
        if (role === "interviewer" && admitted.has(userId)) {
          admitAct.send({}, { target: peersOf([userId]) }).catch(() => {});
        }
        // Candidates aren't told about other candidates
        if (role === "interviewer" || isAdmin(r)) {
          setTimeout(() => {
            if (!current()) return;
            const waiting = role === "interviewer" && !isAdmin(r) && !admitted.has(userId);
            addMessage({ system: true, text: `${nameOf(userId)} ${waiting ? "is waiting to join" : "joined"}` });
          }, 600);
        }
      });
      room.onUserLeave(({ userId }) => {
        if (!current()) return;
        const wasInterviewer = isAdmin((room.getUsers()[userId] || {}).roles) || userId === knownInterviewer.current;
        if (role === "interviewer" || wasInterviewer) addMessage({ system: true, text: `${nameOf(userId)} left` });
        refreshParticipants();
      });

      room.onError((err) => {
        if (!current()) return;
        if (err.code === "banned") {
          patch({ status: "removed" });
          teardown();
        } else if (err.code === "room-full" && Object.keys(room.getPeers()).length === 0) {
          patch({ status: "error", error: "This session is full." });
          teardown();
        } else if (err.code === "relay-failed" || err.code === "identity-failed" || err.code === "plugin-failed") {
          patch({ status: "error", error: "Couldn't reach the connection service. Check your network and try again." });
        }
        // decrypt-failed / handshake-failed come from peers without the right
        // key; they're simply never connected, so there's nothing to show.
      });

      questionAct.onMessage((data, ctx) => {
        if (role !== "candidate" || !isAdmin(ctx.roles) || !pushLimit(ctx.userId)) return;
        const q = validateQuestion(data);
        if (!q) return;
        handlersRef.current.onQuestion?.(q.html);
        addMessage({ system: true, text: `${nameOf(ctx.userId)} sent the question` });
      });

      datasetAct.onMessage((data, ctx) => {
        if (role !== "candidate" || !isAdmin(ctx.roles) || !pushLimit(ctx.userId)) return;
        const d = validateDataset(data);
        if (!d) return;
        handlersRef.current.onDataset?.(d.sql, d.mode);
        addMessage({ system: true, text: `${nameOf(ctx.userId)} sent tables for the SQL tab` });
      });

      admitAct.onMessage((_, ctx) => {
        if (role !== "candidate" || !isAdmin(ctx.roles) || selfAdmitted) return;
        selfAdmitted = true;
        addMessage({ system: true, text: "The interviewer let you in" });
        setSnapshotWanted((n) => n + 1);
        refreshParticipants();
      });

      endAct.onMessage((_, ctx) => {
        if (role !== "candidate" || !isAdmin(ctx.roles)) return;
        patch({ status: "ended" });
        teardown();
      });

      chatAct.onMessage((data, ctx) => {
        if (!chatLimit(ctx.userId)) return;
        const fromInterviewer = isAdmin(ctx.roles);
        // Candidates only listen to the interviewer; the interviewer only to admitted people
        if (role === "candidate" && !fromInterviewer) return;
        if (role === "interviewer" && !fromInterviewer && !admitted.has(ctx.userId)) return;
        const msg = validateChat(data);
        if (!msg) return;
        if (msg.line && !fromInterviewer) delete msg.line; // only interviewers comment on lines
        addMessage({ ...msg, from: ctx.userId, name: nameOf(ctx.userId), fromInterviewer });
      });

      mirrorAct.onMessage((data, ctx) => {
        if (role !== "interviewer" || isAdmin(ctx.roles) || !admitted.has(ctx.userId) || !mirrorLimit(ctx.userId)) return;
        const snap = validateMirror(data);
        if (!snap) return;
        setMirrors((m) => ({ ...m, [ctx.userId]: { ...snap, at: Date.now() } }));
      });

      actionsRef.current = {
        sendChat: (payload) => {
          // Candidates talk to the interviewer; the interviewer to admitted people
          const target = role === "candidate" ? adminPeers() : [...admittedPeers(), ...adminPeers()];
          if (target.length === 0) return false;
          chatAct.send(payload, { target }).catch(() => {});
          return true;
        },
        sendQuestion: (html) => {
          const target = admittedPeers();
          if (target.length) questionAct.send({ html }, { target }).catch(() => {});
        },
        sendDataset: (sql, mode) => {
          const target = admittedPeers();
          if (target.length) datasetAct.send({ sql, mode }, { target }).catch(() => {});
        },
        admit: (userId) => {
          admitted.add(userId);
          saveHost();
          admitAct.send({}, { target: peersOf([userId]) }).catch(() => {});
          addMessage({ system: true, text: `${nameOf(userId)} joined` });
          refreshParticipants();
        },
        sendMirror: (snap) => {
          const target = adminPeers();
          if (target.length) mirrorAct.send(snap, { target }).catch(() => {});
        },
        end: () => endAct.send({}).catch(() => {}),
        kick: (userId) => {
          admitted.delete(userId);
          saveHost();
          setMirrors((m) => {
            const next = { ...m };
            delete next[userId];
            return next;
          });
          room.ban(userId, { reason: "Removed by the interviewer" }).catch(() => {});
          refreshParticipants();
        },
      };

      try {
        const self = await room.getSelf();
        if (!current()) return;
        if (role === "interviewer") {
          saveHost();
          patch({ link: inviteLink(self.roomId, secret) });
        }
        refreshParticipants();
      } catch (e) {
        if (current()) patch({ status: "error", error: `Couldn't start the session: ${e.message || e}` });
      }
    },
    [addMessage, patch, teardown]
  );

  /* ---------------- public API ---------------- */

  const startInterview = useCallback(
    (name) => connect({ role: "interviewer", roomId: randomSecret().slice(0, 16), secret: randomSecret(), name }),
    [connect]
  );

  const joinAsCandidate = useCallback(
    (name) => invite && connect({ role: "candidate", roomId: invite.roomId, secret: invite.secret, name }),
    [connect, invite]
  );

  // Interviewer refreshed the page: rejoin the same room with the same key
  useEffect(() => {
    if (invite) return;
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(HOST_KEY) || "null");
      if (saved && saved.base && saved.secret) {
        connect({
          role: "interviewer",
          roomId: saved.base,
          secret: saved.secret,
          name: saved.name,
          admittedIds: Array.isArray(saved.admitted) ? saved.admitted.filter((id) => typeof id === "string").slice(0, 50) : [],
        });
      }
    } catch {
      // ignore a corrupt entry
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const endInterview = useCallback(() => {
    actionsRef.current?.end();
    window.sessionStorage.removeItem(HOST_KEY);
    // give the "end" message a moment to go out before disconnecting
    setTimeout(() => {
      teardown();
      setState((s) => ({ ...s, role: null, status: "idle", link: "", participants: [] }));
      setMirrors({});
      setMessages([]);
    }, 300);
  }, [teardown]);

  const leave = useCallback(() => {
    teardown();
    patch({ status: "ended" });
  }, [patch, teardown]);

  const sendChat = useCallback(
    (text, extra = {}) => {
      const msg = validateChat({ text, ...extra });
      if (!msg || !actionsRef.current) return false;
      if (!actionsRef.current.sendChat(msg)) return false;
      addMessage({ ...msg, self: true, name: "You", fromInterviewer: state.role === "interviewer" });
      return true;
    },
    [addMessage, state.role]
  );

  return {
    ...state,
    messages,
    mirrors,
    snapshotWanted,
    startInterview,
    joinAsCandidate,
    endInterview,
    leave,
    sendChat,
    sendQuestion: (html) => actionsRef.current?.sendQuestion(html),
    sendDataset: (sql, mode) => actionsRef.current?.sendDataset(sql, mode),
    sendMirror: (snap) => actionsRef.current?.sendMirror(snap),
    kick: (userId) => actionsRef.current?.kick(userId),
    admit: (userId) => actionsRef.current?.admit(userId),
  };
}
