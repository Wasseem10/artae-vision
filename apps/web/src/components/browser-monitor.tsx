"use client";
import Link from "next/link";
import { Inter } from "next/font/google";
import { useEffect, useRef, useState } from "react";
import {
  BrowserPoseRule,
  POSE_CONNECTIONS,
  poseFeatures,
  type Landmark,
} from "@/lib/browser-pose";
import { type PoseWindowModel } from "@/lib/pose-window-fall";
import { FusedMultiPersonFallRule } from "@/lib/multi-person-fall";
import { InferenceHealth, type InferenceSummary } from "@/lib/inference-health";
import { VideoSourceHealth } from "@/lib/video-source-health";
import { openCamera } from "@/lib/camera-access";
import windowModel from "@/lib/fall-window-model.json";
import {
  createCloudSession,
  createPublicDemo,
  eventsPendingCloudSave,
  analyzeCloudFrames,
  analyzePublicDemo,
  cloudEventFields,
  formatTime,
  getNotificationCapabilities,
  loadBrowserWorkspace,
  saveBrowserJob,
  loadCloudSession,
  loadLocalSession,
  mergeSession,
  reviewCloudEvent,
  saveCloudClip,
  saveCloudEvent,
  saveLocal,
  sessionMetadata,
  type BrowserClip,
  type BrowserSession,
  type BrowserEvent,
  type ReviewOutcome,
  type SavedBrowserJob,
  type MonitoringJob,
  type PublicDemoSession,
} from "@/lib/browser-sessions";
import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
  syncApiSession,
} from "@/lib/supabase";
import styles from "./instant-demo.module.css";

import { buildIncidentReport, renderIncidentReportHtml } from "@/lib/incident-report";
import { clipForEvent, formatEvidenceTime, recordingGapSeconds } from "@/lib/event-evidence";
import { startSegmentedRecording, type RecordingState } from "@/lib/segment-recorder";
import { EvidencePlayback } from "./evidence-playback";

const monitorFont = Inter({ subsets: ["latin"], display: "swap", variable: "--font-monitor" });

function IncidentReviewPanel({
  event,
  busy,
  onReview,
  onExport,
  draft,
  onDraft,
}: {
  event: BrowserEvent;
  busy: boolean;
  onReview: (outcome: ReviewOutcome, reviewerNote: string, responseChecklist: string) => void;
  onExport: () => void;
  draft?: { reviewerNote: string; responseChecklist: string };
  onDraft: (draft: { reviewerNote: string; responseChecklist: string }) => void;
}) {
  const savedNote = event.review?.reviewer_note ?? "";
  const savedChecklist = event.review?.response_checklist ?? "";
  const reviewerNote = draft?.reviewerNote ?? savedNote;
  const responseChecklist = draft?.responseChecklist ?? savedChecklist;
  const detailsChanged = reviewerNote.trim() !== savedNote || responseChecklist.trim() !== savedChecklist;

  return <div className={styles.incidentReview}>
    <details>
      <summary>Reviewer note and response steps</summary>
      <p>Record what the caregiver observed. Add your organization’s steps as reference; Artae does not verify that they were completed.</p>
      <label>Reviewer note (optional)
        <textarea value={reviewerNote} maxLength={2000} rows={3} placeholder="What did the reviewer observe or do?" onChange={(e) => onDraft({ reviewerNote: e.target.value, responseChecklist })} />
      </label>
      <label>Organization response steps (optional)
        <textarea value={responseChecklist} maxLength={4000} rows={4} placeholder="Paste the steps your organization uses for this type of alert." onChange={(e) => onDraft({ reviewerNote, responseChecklist: e.target.value })} />
      </label>
    </details>
    {busy && <p role="status">Saving review…</p>}
    <div className={styles.reviewActions}>
      {event.review?.status !== "resolved" && <>
        {event.review?.status !== "acknowledged" && <button type="button" disabled={busy} onClick={() => onReview("acknowledged", reviewerNote, responseChecklist)}>Acknowledge</button>}
        <button type="button" disabled={busy} onClick={() => onReview("resolved", reviewerNote, responseChecklist)}>Mark reviewed</button>
        <button type="button" disabled={busy} onClick={() => onReview("false_alarm", reviewerNote, responseChecklist)}>False alarm</button>
      </>}
      {event.review?.outcome && detailsChanged && <button type="button" disabled={busy} onClick={() => onReview(event.review!.outcome!, reviewerNote, responseChecklist)}>Save review details</button>}
      {event.review?.status === "resolved" && <button type="button" disabled={busy || detailsChanged} onClick={onExport}>Download incident report</button>}
    </div>
    {event.review?.status === "resolved" && detailsChanged && <small>Save the updated details before downloading the report.</small>}
    {event.review?.status === "resolved" && <small>The report is an HTML file you can print to PDF. Download the footage segment separately if needed.</small>}
  </div>;
}

export function BrowserMonitor({ workspace = false, experience = "general" }: { workspace?: boolean; experience?: "general" | "senior-safety" }) {
  const seniorSafety = experience === "senior-safety";
  const videoRef = useRef<HTMLVideoElement>(null),
    canvasRef = useRef<HTMLCanvasElement>(null),
    playbackRef = useRef<HTMLVideoElement>(null);
  const reviewDialogRef = useRef<HTMLDialogElement>(null);
  const [selectedReviewId, setSelectedReviewId] = useState<string | null>(null);
  const [reviewDrafts, setReviewDrafts] = useState<Record<string, { reviewerNote: string; responseChecklist: string }>>({});
  const [allowFallCloud, setAllowFallCloud] = useState(false);
  const current = useRef<BrowserSession | null>(null),
    historyRequest = useRef(0),
    stopRef = useRef<() => void>(() => {}),
    endRef = useRef<() => void>(() => {}),
    active = useRef(false),
    mounted = useRef(true);
  const accountScope = useRef("guest"),
    cloudQueue = useRef(Promise.resolve()),
    audio = useRef<AudioContext | null>(null);
  const [scope, setScope] = useState("guest"),
    [source, setSource] = useState<"sample" | "file" | "webcam">(workspace ? "webcam" : "sample"),
    [file, setFile] = useState<File | null>(null);
  const [job, setJob] = useState<MonitoringJob>(seniorSafety ? "fall" : "presence"),
    [phase, setPhase] = useState("Ready"),
    [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | null>(null),
    [saveProblem, setSaveProblem] = useState<string | null>(null);
  const [recording, setRecording] = useState<{ sessionId: string; state: RecordingState; problem?: string } | null>(null);
  const [session, setSession] = useState<BrowserSession | null>(null),
    [history, setHistory] = useState<BrowserSession[]>([]);
  const [replay, setReplay] = useState<{
    url: string;
    owned: boolean;
    seek: number;
    start: number;
    duration: number;
  } | null>(null);
  const [metrics, setMetrics] = useState({
    frames: 0,
    people: 0,
    seconds: 0,
    state: "Waiting for video",
  });
  const [saving, setSaving] = useState(0),
    [sound, setSound] = useState(true);
  const [fallSample, setFallSample] = useState("fall-lateral");
  const [inferenceMs, setInferenceMs] = useState(0);
  const [inferenceHealth, setInferenceHealth] = useState<InferenceSummary>(() => new InferenceHealth().summary());
  const [poseCoverage, setPoseCoverage] = useState<number | null>(null);
  const [authReady, setAuthReady] = useState(!isSupabaseConfigured());
  const [loadedScope, setLoadedScope] = useState<string | null>(null);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyComplete, setHistoryComplete] = useState(false);
  const [historyProblem, setHistoryProblem] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [jobs, setJobs] = useState<SavedBrowserJob[]>([]);
  const [agentName, setAgentName] = useState("");
  const [selectedAgent, setSelectedAgent] = useState<string | undefined>();
  const [savingJob, setSavingJob] = useState(false);
  const [sessionMinutes, setSessionMinutes] = useState(2);
  const [prompt, setPrompt] = useState("");
  const [cloudConsent, setCloudConsent] = useState(false);
  const [visualStatus, setVisualStatus] = useState("");
  const [visualFrames, setVisualFrames] = useState(0);
  const [caregiverPhone, setCaregiverPhone] = useState("");
  const [smsEnabled, setSmsEnabled] = useState(false);
  const [smsAvailable, setSmsAvailable] = useState(false);
  const [notificationState, setNotificationState] = useState<NotificationPermission | "unsupported">("default");

  const reviewEvent = session?.events.find((event) => event.id === selectedReviewId);
  const availableReviewClip = reviewEvent && session ? clipForEvent(session.clips, reviewEvent.at) : undefined;
  // Use the interval actually opened in the player, even if new segments arrive.
  const reviewGap = reviewEvent && replay ? recordingGapSeconds(replay, reviewEvent.at) : 0;
  const sessionRecording = recording?.sessionId === session?.id ? recording : null;
  const evidencePending = sessionRecording?.state === "recording" || sessionRecording?.state === "finalizing";
  useEffect(() => {
    const dialog = reviewDialogRef.current;
    if (!dialog) return;
    if (reviewEvent && !dialog.open) dialog.showModal();
    if (!reviewEvent && dialog.open) dialog.close();
  }, [reviewEvent]);

  function notifyCaregiver(summary: string) {
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      new Notification("Artae Senior Safety · possible fall", {
        body: `${summary} Check the person immediately.`,
        tag: "artae-possible-fall",
      });
    }
  }

  async function enableBrowserNotifications() {
    if (typeof Notification === "undefined") return setNotificationState("unsupported");
    setNotificationState(await Notification.requestPermission());
  }

  async function saveAgent() {
    if (scope === "guest" || !agentName.trim() || (job === "custom" && !prompt.trim()) || savingJob || running) return;
    const owner = scope;
    setSavingJob(true);
    try {
      const saved = await saveBrowserJob({ id: crypto.randomUUID(), name: agentName.trim(), job, prompt: job === "custom" ? prompt.trim() : "" });
      if (accountScope.current !== owner) return;
      setJobs((rows) => [saved, ...rows]);
      setSelectedAgent(saved.id);
      setPhase("Agent saved to your account · ready to start");
    } catch (e) {
      setSaveProblem(e instanceof Error ? e.message : "Could not save agent.");
    } finally { setSavingJob(false); }
  }

  async function reviewIncident(event: BrowserEvent, outcome: ReviewOutcome, reviewerNote: string, responseChecklist: string) {
    const s = current.current;
    if (!s || reviewing || s.scope !== accountScope.current) return;
    const details = {
      reviewer_note: reviewerNote.trim(),
      response_checklist: responseChecklist.trim(),
    };
    setReviewing(event.id);
    setSaveProblem(null);
    try {
      if (s.scope === "guest" || event.reviewOnly) {
        const review: NonNullable<BrowserEvent["review"]> = {
          status: outcome === "acknowledged" ? "acknowledged" : "resolved",
          outcome, reviewed_at: new Date().toISOString(),
          ...details,
        };
        // Recording persists this session independently. Keep the pending outcome
        // out of that shared object until its own device write has committed.
        await saveLocal({
          ...s,
          events: s.events.map((item) => item.id === event.id ? { ...item, review } : item),
        });
        event.review = review;
      } else {
        // Wait for the account's create/event queue; never claim a remote save optimistically.
        await cloudQueue.current;
        if (!event.saved || s.scope !== accountScope.current)
          throw new Error("Save this alert to your account before reviewing it.");
        Object.assign(event, cloudEventFields(await reviewCloudEvent(s, event, outcome, details)));
      }
      persist(s);
    } catch (e) {
      setSaveProblem(e instanceof Error ? e.message : "Review could not be saved. Please retry.");
    } finally {
      setReviewing(null);
    }
  }

  function downloadIncidentReport(event: BrowserEvent) {
    const s = current.current;
    if (!s || s.scope !== accountScope.current || !s.events.some((item) => item.id === event.id) || event.review?.status !== "resolved") return;
    const report = buildIncidentReport(s, event, {
      reviewerNote: event.review.reviewer_note,
      checklistText: event.review.response_checklist,
      generatedAt: new Date().toISOString(),
    });
    const html = renderIncidentReportHtml(report);
    const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `artae-incident-${event.id}.html`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  useEffect(() => {
    mounted.current = true;
    const notificationTimer = window.setTimeout(
      () => setNotificationState(typeof Notification === "undefined" ? "unsupported" : Notification.permission),
      0,
    );
    if (seniorSafety) {
      void getNotificationCapabilities()
        .then((value) => { if (mounted.current) setSmsAvailable(value.sms); })
        .catch(() => { if (mounted.current) setSmsAvailable(false); });
    }
    let unsubscribe = () => {};
    if (isSupabaseConfigured()) {
      const {
        data: { subscription },
      } = getSupabaseBrowserClient().auth.onAuthStateChange((_event, s) => {
        const next = s?.user.id ?? "guest";
        if (next !== accountScope.current) {
          stopRef.current();
          accountScope.current = next;
          setSelectedAgent(undefined);
          setAgentName("");
          setJobs([]);
          // Clear the previous owner's data before asynchronous account loading.
          setHistory([]);
          setHistoryLoading(true);
          setHistoryComplete(false);
          setHistoryProblem(null);
          setSession(null);
          setReviewDrafts({});
          setReplay(null);
          setLoadedScope(null);
          current.current = null;
          const canvas = canvasRef.current;
          canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
          const playback = playbackRef.current;
          if (playback) {
            playback.pause();
            playback.removeAttribute("src");
            playback.load();
          }
          setMetrics({ frames: 0, people: 0, seconds: 0, state: "Waiting for video" });
          setInferenceMs(0);
          setVisualStatus("");
          setVisualFrames(0);
          setPhase("Ready");
          setSessionMinutes(2);
          setCloudConsent(false);
          setPrompt("");
          if (mounted.current) setScope(next);
        }
        syncApiSession(s);
        if (mounted.current) setAuthReady(true);
      });
      unsubscribe = () => subscription.unsubscribe();
    }
    return () => {
      mounted.current = false;
      window.clearTimeout(notificationTimer);
      unsubscribe();
      stopRef.current();
      void audio.current?.close();
    };
  }, [seniorSafety]);
  useEffect(() => {
    let cancelled = false;
    if (!authReady) return;
    const isCurrent = () => !cancelled && mounted.current && accountScope.current === scope;
    void loadBrowserWorkspace(scope)
      .then((loaded) => {
        if (isCurrent()) {
          setHistory((previous) => {
            // Refresh can overlap local persistence. Keep available rows and the
            // current memory copy, which may contain footage that failed to save.
            const rows = new Map(previous.filter(s => s.scope === scope).map(s => [s.id, s]));
            for (const row of loaded.history) rows.set(row.id, row);
            if (current.current?.scope === scope) rows.set(current.current.id, sessionMetadata(current.current));
            return [...rows.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          });
          if (loaded.jobsComplete) setJobs(loaded.jobs);
          setHistoryComplete(loaded.historyComplete);
          setHistoryProblem(loaded.warning);
        }
      })
      .catch(() => {
        if (isCurrent()) {
          setHistoryComplete(false);
          setHistoryProblem(
            "History could not fully load. Any available history is kept; retry loading your history.",
          );
        }
      }).finally(() => {
        if (isCurrent()) { setLoadedScope(scope); setHistoryLoading(false); }
      });
    return () => {
      cancelled = true;
    };
  }, [scope, authReady, historyRefresh]);
  useEffect(
    () => () => {
      if (replay?.owned) URL.revokeObjectURL(replay.url);
    },
    [replay],
  );
  useEffect(() => {
    const video = playbackRef.current;
    // Selecting another event in the same cloud clip does not reload metadata.
    // Seek immediately when that clip is already loaded.
    if (replay && video && video.readyState >= 1 && video.currentSrc === replay.url) {
      video.currentTime = replay.seek;
    }
  }, [replay]);
  function persist(s: BrowserSession) {
    if (mounted.current && accountScope.current === s.scope) {
      if (current.current === s)
        setSession({ ...s, events: [...s.events], clips: [...s.clips] });
      setHistory((rows) => [sessionMetadata(s), ...rows.filter((r) => r.id !== s.id)]);
    }
    void saveLocal(s).catch(() => {
      if (mounted.current && accountScope.current === s.scope)
        setSaveProblem(
          s.cloud
            ? "Device storage is unavailable. Uploaded account footage is kept; check that remaining uploads finish before leaving."
            : "Local history could not be saved. Storage may be full. Download your recording before leaving.",
        );
    });
  }
  function queueCloud(s: BrowserSession, task: () => Promise<void>) {
    if (s.scope === "guest") return;
    setSaving((n) => n + 1);
    cloudQueue.current = cloudQueue.current
      .then(async () => {
        if (accountScope.current !== s.scope)
          throw new Error("Account changed; sign back in to retry this save");
        await task();
      })
      .catch((e) => {
        if (mounted.current)
          setSaveProblem(
            `Account save failed: ${e instanceof Error ? e.message : "check your connection"}. Local copy retained. Use Retry account save.`,
          );
      })
      .finally(() => {
        if (mounted.current) setSaving((n) => Math.max(0, n - 1));
      });
  }
  function beep() {
    if (!sound || !audio.current) return;
    const osc = audio.current.createOscillator(),
      gain = audio.current.createGain();
    osc.connect(gain);
    gain.connect(audio.current.destination);
    osc.frequency.value = 740;
    gain.gain.value = 0.08;
    osc.start();
    osc.stop(audio.current.currentTime + 0.18);
  }
  function playClip(clip: BrowserClip, at = clip.start) {
    if (clip.blob || clip.url)
      setReplay({
        url: clip.blob ? URL.createObjectURL(clip.blob) : clip.url!,
        owned: !!clip.blob,
        seek: Math.max(0, at - clip.start),
        start: clip.start,
        duration: clip.duration,
      });
  }
  async function start() {
    if (active.current || saving || !authReady || loadedScope !== scope) return;
    if (document.visibilityState === "hidden") {
      setProblem("Keep this tab visible before starting monitoring.");
      return;
    }
    const video = videoRef.current,
      canvas = canvasRef.current;
    if (!video || !canvas) return;
    if (job === "custom" && (!cloudConsent || !prompt.trim())) {
      setProblem("Describe a visible condition and allow AWS frame analysis before starting.");
      return;
    }
    if (source === "file" && !file) {
      setProblem("Choose a video file first.");
      return;
    }
    if (job === "fall" && smsEnabled && !/^\+[1-9]\d{7,14}$/.test(caregiverPhone.trim())) {
      setProblem("Enter the caregiver phone in international format, such as +12065550142.");
      return;
    }
    historyRequest.current++;
    active.current = true;
    setRunning(true);
    setProblem(null);
    setSaveProblem(null);
    setRecording(null);
    setReplay(null);
    setPhase("Loading pose model…");
    setInferenceHealth(new InferenceHealth().summary());
    setInferenceMs(0);
    setVisualStatus("");
    setVisualFrames(0);
    setPoseCoverage(null);
    setMetrics({ frames: 0, people: 0, seconds: 0, state: "Loading" });
    const s: BrowserSession = {
      id: crypto.randomUUID(),
      scope,
      name:
        source === "webcam"
          ? "My webcam"
          : source === "file"
            ? file!.name
            : job === "fall"
              ? `Sample: ${fallSample}`
              : "Sample: person in view",
      job,
      agentId: selectedAgent,
      prompt: job === "custom" ? prompt.trim() : "",
      caregiverPhone: job === "fall" && scope !== "guest" && smsEnabled ? caregiverPhone.trim() : undefined,
      createdAt: new Date().toISOString(),
      events: [],
      clips: [],
    };
    if (selectedAgent && agentName.trim()) s.name = `${agentName.trim()} · ${s.name}`;
    current.current = s;
    persist(s);
    let worker: Worker | null = null,
      media: MediaStream | null = null;
    let recordingHandle: { stop: () => void } | null = null;
    let animation: ReturnType<typeof setInterval> | undefined,
      loadTimer: ReturnType<typeof setTimeout> | undefined,
      endTimer: ReturnType<typeof setTimeout> | undefined;
    let inferenceTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingTimestamp: number | null = null;
    const health = new InferenceHealth();
    let sourceUrl: string | null = null,
      stopped = false,
      bitmapPending = false,
      lastSent = -1,
      lastVideo = -1,
      lastAt = 0,
      frames = 0,
      startTime = 0;
    let cancelLoading: (() => void) | undefined;
    let visiblePoses: { id: number; landmarks: Landmark[] }[] = [];
    let recentPose: { at: number; found: boolean }[] = [];
    const engine = new BrowserPoseRule("presence");
    const fallTracker = job === "fall" ? new FusedMultiPersonFallRule(windowModel as PoseWindowModel) : null;
    const frameCanvas = document.createElement("canvas");
    const visualBuffer: { at_seconds: number; jpeg: string }[] = [];
    let visualPending = false, lastVisualSample = -1, lastVisualCheck = -5;
    const fallVisualBuffer: { at_seconds: number; jpeg: string }[] = [];
    let lastFallVisualSample = -1;
    let publicFallSessionPromise: Promise<PublicDemoSession | null> | null = null;
    let publicCustomSessionPromise: Promise<PublicDemoSession> | null = null;
    const now = () =>
      source === "webcam"
        ? (performance.now() - startTime) / 1000
        : video.currentTime;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      document.removeEventListener("visibilitychange", stopWhenHidden);
      active.current = false;
      cancelLoading?.();
      clearInterval(animation);
      clearTimeout(loadTimer);
      clearTimeout(endTimer);
      clearTimeout(inferenceTimer);
      worker?.terminate();
      recordingHandle?.stop();
      media?.getTracks().forEach((t) => t.stop());
      video.pause();
      video.srcObject = null;
      if (sourceUrl) {
        video.removeAttribute("src");
        video.load();
        URL.revokeObjectURL(sourceUrl);
      }
      if (mounted.current) {
        setRunning(false);
        setMetrics((previous) => ({ ...previous, people: 0, state: "Monitoring stopped" }));
        setPhase("Stopped · history kept");
        persist(s);
      }
    };
    // Background tabs can throttle capture and inference independently. End the
    // session rather than silently carrying a fall history across that gap.
    const stopWhenHidden = () => {
      if (stopped || document.visibilityState !== "hidden") return;
      setProblem("Monitoring stopped because this tab was hidden. Existing results and available footage are kept. Keep the tab visible and start a new session to continue.");
      stop();
    };
    stopRef.current = stop;
    document.addEventListener("visibilitychange", stopWhenHidden);
    // A recorded clip can end while its final frame is still in the pose
    // worker. Let the last sampled frame finish before closing the session.
    endRef.current = () => {
      if (!stopped && !endTimer) endTimer = setTimeout(stop, 500);
    };
    try {
      if (sound) {
        audio.current ??= new AudioContext();
        await audio.current.resume();
      }
      if (stopped) return;
      if (scope === "guest" && job === "fall" && (source === "sample" || allowFallCloud)) {
        setVisualStatus("Checking optional AWS review. On-device detection can run without it.");
        publicFallSessionPromise = createPublicDemo(
          "A person transitions from upright to the floor and remains down. Distinguish this from normal sitting, kneeling, or bending.",
        ).then((publicSession) => {
          if (mounted.current && current.current === s) setVisualStatus("AWS review is ready for a possible fall.");
          return publicSession;
        }).catch(() => {
          if (mounted.current && current.current === s) setVisualStatus("AWS review is unavailable. On-device detection and local evidence will continue.");
          return null;
        });
      }
      if (scope === "guest" && job === "custom") {
        setVisualStatus("Connecting AWS visual checks…");
        publicCustomSessionPromise = createPublicDemo(prompt.trim());
        await publicCustomSessionPromise;
      }
      if (stopped) return;
      worker = new Worker("/vision/pose-worker.js");
      await new Promise<void>((resolve, reject) => {
        cancelLoading = () => reject(new Error("Start cancelled"));
        loadTimer = setTimeout(
          () =>
            reject(
              new Error(
                "Model loading timed out. Check your connection and try again.",
              ),
            ),
          45000,
        );
        worker!.onerror = (e) => {
          clearTimeout(loadTimer);
          reject(
            new Error(
              `Pose engine could not load: ${e.message || "try current Chrome or Edge"}`,
            ),
          );
        };
        worker!.onmessage = ({ data }) => {
          if (data.type === "ready") {
            clearTimeout(loadTimer);
            resolve();
          } else if (data.type === "error") {
            clearTimeout(loadTimer);
            reject(new Error(data.message));
          }
        };
        worker!.postMessage({ type: "init", numPoses: job === "fall" ? 4 : 1 });
      });
      cancelLoading = undefined;
      if (stopped) return;
      setPhase(
        source === "webcam"
          ? "Allow camera access in your browser…"
          : "Opening video…",
      );
      if (source === "webcam") {
        const cameraStart = new AbortController();
        cancelLoading = () => cameraStart.abort();
        media = await openCamera(() => navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 24 },
          },
          audio: false,
        }), cameraStart.signal).finally(() => { cancelLoading = undefined; });
        if (stopped) {
          media.getTracks().forEach((t) => t.stop());
          return;
        }
        video.removeAttribute("src");
        video.srcObject = media;
      } else {
        sourceUrl = source === "file" ? URL.createObjectURL(file!) : null;
        video.src =
          sourceUrl ??
          `/vision/samples/${job === "fall" ? fallSample : "person"}.mp4`;
        video.load();
      }
      await new Promise<void>((resolve, reject) => {
        cancelLoading = () => reject(new Error("Start cancelled"));
        loadTimer = setTimeout(
          () =>
            reject(
              new Error(
                "Video did not start. Try a supported MP4 or allow camera access.",
              ),
            ),
          15000,
        );
        void video.play().then(resolve, reject);
      }).finally(() => {
        clearTimeout(loadTimer);
        cancelLoading = undefined;
      });
      if (stopped) return;
      if (!video.videoWidth)
        throw new Error("No decoded frames received. Try another video file.");
      startTime = performance.now();
      const sourceHealth = new VideoSourceHealth(startTime);
      s.createdAt = new Date().toISOString();
      queueCloud(s, async () => {
        await createCloudSession(s);
        s.cloud = true;
        persist(s);
      });
      const ratio = Math.min(1, 1280 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * ratio);
      canvas.height = Math.round(video.videoHeight * ratio);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas is unavailable");
      const recordingFailure = (message = "Recording stopped. New footage is unavailable. Existing recordings are kept. Start a new session to retry.") => {
        if (mounted.current && current.current === s && accountScope.current === s.scope)
          setRecording({ sessionId: s.id, state: "failed", problem: message });
      };
      let captureStream: MediaStream | null = null;
      try {
        const mime = ["video/webm;codecs=vp8", "video/webm", "video/mp4"].find(
          (t) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t),
        );
        if (!mime || typeof canvas.captureStream !== "function") {
          recordingFailure("Recording is unsupported here. Replay is unavailable. Try current Chrome or Edge.");
        } else {
          captureStream = canvas.captureStream(20);
          recordingHandle = startSegmentedRecording({
            stream: captureStream, mimeType: mime, now,
            onState: (state) => {
              if (mounted.current && current.current === s && accountScope.current === s.scope)
                setRecording((previous) => ({ ...(previous?.sessionId === s.id ? previous : {}), sessionId: s.id, state }));
            },
            onFailure: () => recordingFailure(),
            onSegment: ({ blob, start, duration }) => {
              const clip: BrowserClip = { id: crypto.randomUUID(), start, duration,
                width: canvas.width, height: canvas.height, blob };
              s.clips.push(clip);
              persist(s);
              queueCloud(s, async () => {
                await createCloudSession(s);
                await saveCloudClip(s, clip);
                s.cloud = true;
                persist(s);
              });
            },
          });
        }
      } catch {
        captureStream?.getTracks().forEach((track) => track.stop());
        recordingFailure();
      }
      worker.onmessage = ({ data }) => {
        if (stopped) return;
        if (data.type === "error") {
          setProblem(`Detection stopped: ${data.message}`);
          stop();
          return;
        }
        if (data.type !== "result") return;
        if (pendingTimestamp === null || data.timestamp !== pendingTimestamp) {
          setProblem("Detection stopped because a video result could not be verified. Your existing results are kept. Start a new session to retry.");
          stop();
          return;
        }
        clearTimeout(inferenceTimer);
        bitmapPending = false;
        pendingTimestamp = null;
        setInferenceHealth(health.add(performance.now(), data.inferenceMs));
        setInferenceMs(Math.round(data.inferenceMs ?? 0));
        frames++;
        const poses: Landmark[][] = data.poses ?? [data.landmarks ?? []];
        const usable = poses.map((landmarks) => ({ landmarks, features: poseFeatures(landmarks, canvas.width, canvas.height) }))
          .filter((pose): pose is { landmarks: Landmark[]; features: NonNullable<ReturnType<typeof poseFeatures>> } => !!pose.features);
        const primaryLandmarks: Landmark[] = data.primaryLandmarks ?? data.landmarks ?? [];
        const primaryFeatures = poseFeatures(primaryLandmarks, canvas.width, canvas.height);
        const tracked = fallTracker?.update(primaryFeatures, usable.map((pose) => pose.features), lastSent) ?? [];
        visiblePoses = job === "fall"
          ? tracked.map((pose) => ({ id: pose.id, landmarks: pose.source === "primary" ? primaryLandmarks : usable[pose.index].landmarks }))
          : usable[0] ? [{ id: 1, landmarks: usable[0].landmarks }] : [];
        const f = usable[0]?.features ?? null;
        if (job === "fall") {
          recentPose = recentPose.filter((sample) => lastSent - sample.at <= 5);
          recentPose.push({ at: lastSent, found: tracked.length > 0 });
          if (recentPose.length >= 10 && lastSent - recentPose[0].at >= 1.5) {
            setPoseCoverage(Math.round(100 * recentPose.filter((sample) => sample.found).length / recentPose.length));
          }
        }
        const presenceHit = job === "presence" && engine.update(f, lastSent);
        const detections = job === "fall" ? tracked.map((pose) => ({
          id: pose.id, features: pose.features, temporalHit: pose.temporalHit, windowHit: pose.windowHit,
        })) : job === "presence" ? [{ id: 1, features: f, temporalHit: presenceHit, windowHit: false }] : [];
        for (const detection of detections) {
        const { id: personTrackId, features, temporalHit, windowHit } = detection;
        const urgentCount = s.events.filter((event) => !event.reviewOnly).length;
        const reviewCount = s.events.filter((event) => event.reviewOnly).length;
        if (windowHit && !temporalHit && reviewCount < 20 &&
            !s.events.some((event) => event.personTrackId === personTrackId && Math.abs(event.at - lastSent) <= 3)) {
          s.events.push({
            id: crypto.randomUUID(), at: lastSent,
            title: `Motion to review · person ${personTrackId} — unverified`,
            visibility: features?.visibility ?? 0,
            personTrackId,
            reviewOnly: true,
            detectionSource: "pose_window_v1",
            review: { status: "open", outcome: null },
          });
          // Suggestions are saved locally for footage review. They never beep,
          // request browser notifications, call AWS review, or create cloud alerts.
          persist(s);
        }
        if (temporalHit && urgentCount < 20) {
          const recentReview = [...s.events].reverse().find((event) =>
            event.reviewOnly && !event.review?.outcome &&
            event.personTrackId === personTrackId &&
            lastSent >= event.at && lastSent - event.at <= 3);
          let event: BrowserEvent;
          if (recentReview) {
            event = recentReview;
            event.at = lastSent;
            event.title = job === "fall" ? `Possible fall · person ${personTrackId} — please review` : "Person detected";
            event.visibility = features?.visibility ?? 0;
            event.reviewOnly = false;
            event.detectionSource = "temporal_and_pose_window";
          } else {
            event = {
              id: crypto.randomUUID(),
              at: lastSent,
              title: job === "fall" ? `Possible fall · person ${personTrackId} — please review` : "Person detected",
              visibility: features?.visibility ?? 0,
              personTrackId: job === "fall" ? personTrackId : undefined,
              detectionSource: "temporal_rule",
              review: { status: "open", outcome: null },
            };
            s.events.push(event);
          }
          persist(s);
          beep();
          if (job === "fall") notifyCaregiver(event.title);
          if (scope === "guest" && job === "fall") {
            const batch = fallVisualBuffer.slice(-8);
            if (!publicFallSessionPromise || !batch.length) {
              setVisualStatus("Local possible fall saved. No cloud analysis was performed for this event.");
            } else {
              visualPending = true;
              setVisualStatus("Local possible fall saved. Checking AWS review availability…");
              void publicFallSessionPromise.then((publicSession) => {
                if (!publicSession) {
                  if (mounted.current && current.current === s)
                    setVisualStatus("Local possible fall saved. AWS review is unavailable for this event.");
                  return null;
                }
                if (mounted.current && current.current === s)
                  setVisualStatus("Amazon Nova is reviewing the possible fall sequence…");
                return analyzePublicDemo(publicSession, batch);
              }).then((result) => {
                if (!result) return;
                if (mounted.current && current.current === s)
                  setVisualFrames((n) => n + result.frames_analyzed);
                event.title = `Possible fall · person ${personTrackId} — please review`;
                const existingReview = event.review;
                const enrichment = result.event ? cloudEventFields(result.event) : { summary: result.summary };
                Object.assign(event, enrichment, {
                  // Public demo analysis enriches a guest incident; it does not save an account copy.
                  saved: false,
                  // A late AWS result must not reopen an incident that a caregiver already reviewed.
                  review: existingReview?.outcome ? existingReview : result.event?.details.review ?? existingReview,
                });
                if (mounted.current && current.current === s)
                  setVisualStatus(result.event
                    ? "Nova reviewed the whole scene and prepared a caregiver response. Check the person shown in the local alert."
                    : `Nova result: ${result.summary} The local candidate remains available for human review.`);
                persist(s);
              }).catch((error) => {
                if (mounted.current && current.current === s)
                  setVisualStatus(error instanceof Error ? `AWS review unavailable: ${error.message}` : "AWS review unavailable; local alert kept.");
              }).finally(() => { visualPending = false; });
            }
          } else {
            queueCloud(s, async () => {
              await createCloudSession(s);
              const result = await saveCloudEvent(s, event);
              Object.assign(event, cloudEventFields(result));
              s.cloud = true;
              persist(s);
            });
          }
          if (urgentCount + 1 >= 20) {
            stop();
            setPhase("Stopped at the 20-alert session limit · logs and footage kept");
          }
        }
        }
        setMetrics({
          frames,
          people: visiblePoses.length,
          seconds: lastSent,
          state: visiblePoses.length
            ? {
                unarmed: "Watching posture",
                upright: "Person tracked",
                descending: "Checking movement",
                alerted: "Event detected",
              }[job === "fall" ? (tracked.find((pose) => pose.status === "descending")?.status ?? tracked.find((pose) => pose.status === "alerted")?.status ?? tracked[0]?.status ?? "unarmed") : engine.status]
            : "No clear body pose",
        });
      };
      worker.onerror = () => {
        if (!stopped) {
          setProblem(
            "Pose processing stopped unexpectedly. Your existing results are kept.",
          );
          stop();
        }
      };
      setPhase("Analyzing real video");
      setMetrics({ frames: 0, people: 0, seconds: 0, state: "Looking for a body pose" });
      const draw = () => {
        if (stopped) return;
        if (media?.getVideoTracks().some((track) => track.readyState === "ended")) {
          setProblem("Monitoring stopped because the camera disconnected. Your existing results are kept. Reconnect it and start a new session.");
          stop();
          return;
        }
        // Muted/disabled tracks can still yield an advancing video clock. Do not
        // analyze their placeholder frames or carry fall history across the gap.
        if (media?.getVideoTracks().some((track) => track.muted || !track.enabled)) {
          setProblem("Monitoring stopped because the camera stopped supplying video. Existing results and available footage are kept. Check the camera and start a new session.");
          stop();
          return;
        }
        // A frozen input may leave no worker request pending, so the model's
        // response watchdog cannot detect it. Normal EOF keeps its final-frame grace period.
        if (!video.ended && sourceHealth.stalled(video.currentTime, video.readyState, performance.now())) {
          setProblem("Monitoring stopped because the video source stopped advancing for 15 seconds. Your existing results are kept. Check the video source and start a new session.");
          stop();
          return;
        }
        lastAt = now();
        if (lastAt >= (scope === "guest" ? 120 : sessionMinutes * 60)) {
          stop();
          return;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        if (job === "fall" && video.readyState >= 2 && lastAt - lastFallVisualSample >= 0.35) {
          lastFallVisualSample = lastAt;
          const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
          frameCanvas.width = Math.round(video.videoWidth * scale);
          frameCanvas.height = Math.round(video.videoHeight * scale);
          frameCanvas.getContext("2d")!.drawImage(video, 0, 0, frameCanvas.width, frameCanvas.height);
          fallVisualBuffer.push({ at_seconds: lastAt, jpeg: frameCanvas.toDataURL("image/jpeg", .72).split(",")[1] });
          if (fallVisualBuffer.length > 12) fallVisualBuffer.shift();
        }
        if (job === "custom" && video.readyState >= 2 && lastAt - lastVisualSample >= 1) {
          lastVisualSample = lastAt;
          const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
          frameCanvas.width = Math.round(video.videoWidth * scale);
          frameCanvas.height = Math.round(video.videoHeight * scale);
          frameCanvas.getContext("2d")!.drawImage(video, 0, 0, frameCanvas.width, frameCanvas.height);
          visualBuffer.push({ at_seconds: lastAt, jpeg: frameCanvas.toDataURL("image/jpeg", .7).split(",")[1] });
          if (visualBuffer.length > 4) visualBuffer.shift();
          if (visualBuffer.length === 4 && !visualPending && lastAt - lastVisualCheck >= 5) {
            visualPending = true;
            lastVisualCheck = lastAt;
            const batch = [...visualBuffer];
            setVisualStatus("AWS is checking four sampled frames…");
            const checkVisualCondition = async () => {
              try {
                if (scope !== "guest") await createCloudSession(s);
                const result = scope === "guest"
                  ? await analyzePublicDemo(await publicCustomSessionPromise!, batch)
                  : await analyzeCloudFrames(s, batch);
                if (accountScope.current !== s.scope) return;
                setVisualFrames((n) => n + result.frames_analyzed);
                setVisualStatus(`${result.status === "match" ? "Condition matched" : result.status === "no_match" ? "Not seen" : result.status === "uncertain" ? "Uncertain" : "Unsupported request"}: ${result.summary}${result.cooldown ? " (duplicate alert suppressed)" : ""}`);
                if (result.event) {
                  s.events.push({ id: result.event.source_event_id, at: result.event.occurred_at_seconds,
                    title: "Visual condition matched", visibility: 0, ...cloudEventFields(result.event), saved: scope !== "guest" });
                  if (scope !== "guest") s.cloud = true;
                  persist(s);
                  if (!stopped) beep();
                }
                if (result.status === "unsupported" || s.events.length >= 20) {
                  stop();
                  setProblem(result.status === "unsupported" ? result.summary : "20-alert limit reached. Start another run when ready.");
                }
              } catch (e) {
                stop();
                setVisualStatus("Visual analysis stopped because the last check failed.");
                setProblem(e instanceof Error ? e.message : "AWS visual analysis failed; this job has stopped.");
              } finally {
                // The server's cooldown starts when the result commits, not
                // when capture began. Never immediately enqueue another check.
                lastVisualCheck = now();
                visualPending = false;
              }
            };
            if (scope === "guest") void checkVisualCondition();
            else queueCloud(s, checkVisualCondition);
          }
        }
        ctx.strokeStyle = "#d8e7f3";
        ctx.lineWidth = 3;
        for (const pose of visiblePoses) {
        for (const [a, b] of POSE_CONNECTIONS) {
          const p = pose.landmarks[a],
            q = pose.landmarks[b];
          if (
            !p ||
            !q ||
            (p.visibility ?? 0) < 0.6 ||
            (q.visibility ?? 0) < 0.6
          )
            continue;
          ctx.beginPath();
          ctx.moveTo(p.x * canvas.width, p.y * canvas.height);
          ctx.lineTo(q.x * canvas.width, q.y * canvas.height);
          ctx.stroke();
        }
        const head = pose.landmarks[0];
        if (head && (head.visibility ?? 0) >= 0.6 && job === "fall") {
          ctx.font = "bold 18px Arial";
          ctx.fillStyle = "#ffffff";
          ctx.fillText(`P${pose.id}`, head.x * canvas.width + 8, head.y * canvas.height - 10);
        }
        }
        if (
          !bitmapPending &&
          lastAt - lastSent >= 0.095 &&
          video.currentTime !== lastVideo &&
          video.readyState >= 2
        ) {
          bitmapPending = true;
          // Covers both bitmap creation and a worker that silently stops replying.
          // Wall-clock deadline: a frozen video clock must not hide a stalled model.
          inferenceTimer = setTimeout(() => {
            if (stopped) return;
            setProblem("Detection stopped because the model did not respond for 15 seconds. Your existing results are kept. Start a new session to retry.");
            stop();
          }, 15000);
          lastSent = lastAt;
          lastVideo = video.currentTime;
          void createImageBitmap(video)
            .then((bitmap) => {
              if (stopped) {
                bitmap.close();
                return;
              }
              pendingTimestamp = performance.now();
              worker!.postMessage(
                { type: "frame", bitmap, timestamp: pendingTimestamp },
                [bitmap],
              );
            })
            .catch(() => {
              bitmapPending = false;
              if (!stopped) {
                setProblem(
                  "Could not read video frames. Choose a supported video file.",
                );
                stop();
              }
            });
        }
      };
      draw();
      // Sampling must not depend on browser paint callbacks. Chrome may reduce
      // requestAnimationFrame cadence for embedded/occluded previews to ~1 FPS.
      // Inference is best-effort ~10 FPS, matching the scored browser replay.
      animation = setInterval(draw, 50);
    } catch (e) {
      if (!stopped)
        setProblem(
          e instanceof Error && e.name === "NotAllowedError"
            ? "Camera permission denied. Allow it in the address bar, or choose a video file."
            : e instanceof Error
              ? e.message
              : "Could not start detection.",
        );
      stop();
    }
  }
  async function retrySave() {
    const s = current.current;
    if (!s || scope === "guest") return;
    setSaveProblem(null);
    queueCloud(s, async () => {
      await createCloudSession(s);
      s.cloud = true;
      for (const e of eventsPendingCloudSave(s)) {
        const result = await saveCloudEvent(s, e);
        Object.assign(e, cloudEventFields(result));
      }
      for (const clip of s.clips)
        if (!clip.saved && clip.blob) await saveCloudClip(s, clip);
      persist(s);
    });
  }
  async function openSession(s: BrowserSession, cloudOnly = false) {
    if (running || saving || reviewing || s.scope !== accountScope.current) return;
    const request = ++historyRequest.current;
    const isCurrentRequest = () => mounted.current && !active.current &&
      request === historyRequest.current && s.scope === accountScope.current;
    // History rows intentionally omit blobs. Keep the current session's full
    // in-memory copy: it may be the only recording after a device save fails.
    const memory = current.current;
    const reuseMemory = !cloudOnly && memory?.id === s.id && memory.scope === s.scope;
    if (!reuseMemory) setSaveProblem(null);
    let loaded = reuseMemory ? memory : s;
    let warning: string | null = null;
    if (!cloudOnly && !reuseMemory) {
      try { loaded = await loadLocalSession(s); }
      catch { warning = "Local footage could not load. Trying the account copy if available."; }
    }
    if (!isCurrentRequest()) return;
    if (s.cloud)
      try {
        const remote = await loadCloudSession(s);
        loaded = cloudOnly ? remote : mergeSession(loaded, remote);
      } catch {
        warning = cloudOnly
          ? "Could not open the account copy. Your local recording has not been removed."
          : "Account history is unavailable right now. Showing any recordings saved on this device.";
        if (cloudOnly) {
          if (isCurrentRequest()) setSaveProblem(warning);
          return;
        }
      }
    if (!isCurrentRequest()) return;
    if (warning) setSaveProblem(warning);
    current.current = loaded;
    setSession(loaded);
    setInferenceHealth(new InferenceHealth().summary());
    setInferenceMs(0);
    setMetrics({ frames: 0, people: 0, seconds: 0, state: "Session history · monitoring stopped" });
    setReplay(null);
    setPhase(cloudOnly ? "Account copy · streamed from cloud storage" : "Session history");
    if (loaded.clips[0]) playClip(loaded.clips[0]);
  }
  return (
    <main className={`${styles.page} ${seniorSafety ? `${styles.seniorPage} ${monitorFont.variable}` : ""}`}>
      <header className={styles.header}>
        <Link className={styles.brand} href="/">
          artae.
        </Link>
        <div>
          <Link href="/engineering">Engineering</Link>
          {scope !== "guest" && <Link href="#saved-agents">My agents</Link>}
          <Link href="#history">Past footage</Link>
          {scope === "guest" ? <Link href="/login?next=live">Sign in to save</Link> :
            <button disabled={running || saving > 0 || savingJob} onClick={() => void getSupabaseBrowserClient().auth.signOut()}>Sign out</button>}
        </div>
      </header>
      <section className={styles.intro}>
        <small>{seniorSafety ? "MONITORING WORKSPACE · HUMAN REVIEW REQUIRED" : "REAL DETECTION · NO INSTALLATION"}</small>
        <h1>Give your camera one clear job.</h1>
        <p>
          {seniorSafety
            ? "Connect video, watch detections, and review the evidence. Start with a staged sample to explore the workflow."
            : "Choose a job, connect video, and watch real detections appear. Start with person detection to check your setup."}
        </p>
      </section>
      <section id="monitor-setup" className={styles.workspace}>
        <div className={styles.dashboardTop}>
        <div className={styles.setupPanel}>
        {scope !== "guest" && <div className={styles.savedJobSetup}>
          <label>Agent name <input maxLength={80} value={agentName} placeholder="e.g. Hallway safety" disabled={running || savingJob} onChange={(e) => { setAgentName(e.target.value); setSelectedAgent(undefined); }} /></label>
          <button disabled={running || savingJob || !agentName.trim() || (job === "custom" && !prompt.trim()) || !!selectedAgent} onClick={() => void saveAgent()}>
            {savingJob ? "Saving agent…" : selectedAgent ? "Agent saved" : "Save this agent"}
          </button>
        </div>}
        <div className={styles.setup}>
          <label>
            1. What should it watch for?
            <select
              value={job}
              disabled={running || saving > 0}
              onChange={(e) => { setJob(e.target.value as MonitoringJob); setSelectedAgent(undefined); }}
            >
              <option value="fall">A possible fall · experimental</option>
              <option value="presence">A person in view</option>
              <option value="custom">Describe a visual condition · AWS</option>
            </select>
          </label>
          <label>
            2. Connect video
            <select
              value={source}
              disabled={running || saving > 0}
              onChange={(e) => setSource(e.target.value as typeof source)}
            >
              <option value="sample">Use a sample video</option>
              <option value="file">Upload my video</option>
              <option value="webcam">Use my webcam</option>
            </select>
          </label>
          {source === "file" && (
            <label>
              Choose a video
              <input
                accept="video/*"
                disabled={running}
                type="file"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </label>
          )}
          {source === "sample" && job === "fall" && (
            <label>
              Sample scenario
              <select
                disabled={running || saving > 0}
                value={fallSample}
                onChange={(e) => setFallSample(e.target.value)}
              >
                <option value="fall-lateral">Staged lateral fall</option>
                <option value="fall-forward">Staged forward fall</option>
                <option value="fall-backwards">Staged backward fall</option>
                <option value="sitting">Sitting · no fall expected</option>
                <option value="bending">Bending · no fall expected</option>
              </select>
            </label>
          )}
          {scope !== "guest" && <label>
            Session duration
            <select value={sessionMinutes} disabled={running || saving > 0} onChange={(e) => setSessionMinutes(Number(e.target.value))}>
              <option value={2}>2 minutes</option>
              <option value={15}>15 minutes</option>
              <option value={60}>60 minutes</option>
            </select>
          </label>}
          <button
            className={styles.start}
            disabled={!running && (saving > 0 || !authReady || loadedScope !== scope)}
            onClick={() => (running ? stopRef.current() : void start())}
          >
            {running ? "Stop agent" : !authReady ? "Checking account…" : loadedScope !== scope ? "Loading your workspace…" : saving > 0 ? "Finishing uploads…" : "Start agent"}
          </button>
        </div>
        {job === "fall" && <div className={styles.caregiverSetup}>
          <div><strong>3. Alert preferences</strong><p>Possible-fall alerts appear here with optional sound. Unverified motion suggestions stay silent.</p></div>
          <button type="button" onClick={() => void enableBrowserNotifications()} disabled={notificationState === "granted" || notificationState === "unsupported"}>
            {notificationState === "granted" ? "Browser alert enabled" : notificationState === "unsupported" ? "Browser alerts unavailable" : "Enable browser alert"}
          </button>
          {scope === "guest" ? <span className={styles.smsNotice}>Guest alerts stay on this device. <Link href="/privacy">Data & privacy</Link></span> : !smsAvailable ? <span className={styles.smsNotice}>SMS is unavailable in this workspace. In-app, sound, and permitted browser alerts are available.</span> : <>
            <label className={styles.smsToggle}><input type="checkbox" checked={smsEnabled} disabled={running} onChange={(event) => setSmsEnabled(event.target.checked)} /> Send AWS SMS on a possible fall</label>
            {smsEnabled && <label className={styles.phoneField}>Caregiver phone in international format<input type="tel" inputMode="tel" placeholder="+12065550142" value={caregiverPhone} disabled={running} onChange={(event) => setCaregiverPhone(event.target.value)} /><small>AWS sandbox accounts can text verified numbers only.</small></label>}
          </>}
        </div>}
        {job === "custom" && <div className={styles.customJob}>
          <label>What visible condition should trigger an in-app alert?
            <textarea maxLength={500} value={prompt} disabled={running || saving > 0} placeholder="e.g. Someone is holding a red bottle" onChange={(e) => { setPrompt(e.target.value); setSelectedAgent(undefined); }} />
          </label>
          <div className={styles.clipList}>
            {["A person is raising a hand", "A person is wearing a blue top", "A worker is not wearing a hard hat"].map((example) => <button key={example} disabled={running || saving > 0} onClick={() => { setPrompt(example); setSelectedAgent(undefined); }}>{example}</button>)}
          </div>
          <label className={styles.consent}><input type="checkbox" checked={cloudConsent} disabled={running} onChange={(e) => setCloudConsent(e.target.checked)} /> Allow sampled video frames to be sent to Amazon Bedrock for this job. Use footage you have permission to share.</label>
          <p>Four frames are sampled over about four seconds, then checked by AWS. Checks depend on network/model speed and can miss brief actions. Only an in-app alert is sent—no phone calls, identity recognition, or medical decisions.</p>
        </div>}
        {job === "fall" && scope === "guest" && <div className={styles.cloudPreference}>
          {source === "sample" ? <p>The staged sample may send event frames to AWS for optional context. Local detection works if AWS is unavailable.</p> :
            <label><input type="checkbox" checked={allowFallCloud} disabled={running} onChange={(e) => setAllowFallCloud(e.target.checked)} /><span>Allow event frames from my video to be sent to AWS for optional review.</span></label>}
        </div>}
        <div className={styles.monitorLimits}>
          <p>Experimental. Monitoring stops when this tab is hidden. Use a recorded sample; do not fall to test.</p>
          <details><summary>Setup & monitoring limits</summary><p>
          {job === "custom" ? "Describe one observable condition. Clear lighting and an unobstructed view improve results. An AI match still needs your review." : job === "fall"
            ? "Keep each person’s full body visible. Up to four people are tracked in this browser session; a possible fall requires upright posture, descent, then a sustained horizontal posture. Use a recorded clip; do not fall to test this. This is experimental, not an emergency monitoring system."
            : "A visible body pose sustained for one second creates an alert. One person is tracked at a time; small or obscured people may not be detected."}{" "}
          This run stops after {scope === "guest" ? 2 : sessionMinutes} minutes, 20 alerts, when you press Stop, or when this tab is hidden. No audio is recorded. Keep the tab visible; return and start a new session after switching tabs or minimizing the browser.
        </p></details></div>
        </div>
        <div className={styles.monitorPanel}>
        <div className={styles.ruleBar}>
          <strong role="status">{phase}</strong>
          <label>
            <input
              type="checkbox"
              checked={sound}
              disabled={running}
              onChange={(e) => setSound(e.target.checked)}
            />{" "}
            Sound on detection
          </label>
        </div>
        <div className={styles.content}>
          <section className={styles.camera}>
            <div className={styles.videoStage}>
              <video
                className={styles.sourceVideo}
                ref={videoRef}
                muted
                playsInline
                onEnded={() => endRef.current()}
              />
              <canvas
                ref={canvasRef}
                aria-label="Live video with real body-pose overlay"
              />
              {!running && (
                <div className={`${styles.stageEmpty} ${seniorSafety && job === "fall" && source === "sample" && !session ? styles.samplePreview : ""}`}>
                  <strong>{session ? "Agent stopped" : seniorSafety && source === "sample" ? job === "fall" ? "Staged fall sample ready" : "Sample video ready" : "Ready when you are"}</strong>
                  <span>{session ? "Your event log and recorded footage are kept below." : seniorSafety && source === "sample" ? "Press Start agent to see pose detection and the incident log." : "Choose video above, then Start agent."}</span>
                </div>
              )}
              <span className={styles.cameraLabel}>
                {job === "custom" ? "AWS visual checks · real pose overlay" : "MediaPipe pose · on-device"}
              </span>
            </div>
            <div className={styles.controls}>
              <span>
                {metrics.frames} frames analyzed · {metrics.people} {job === "fall" ? metrics.people === 1 ? "pose track" : "pose tracks" : metrics.people === 1 ? "person" : "people"} ·{" "}
                {formatTime(metrics.seconds)}
              </span>
              <span>{metrics.state}</span>
            </div>
            <p className={styles.note}>Model processing: {inferenceMs} ms/frame. Keep this tab visible while monitoring.</p>
            <details className={styles.note}>
              <summary>Session diagnostics</summary>
              <p>MediaPipe Pose Landmarker Lite · CPU / WebAssembly · on this device</p>
              <p>
                {inferenceHealth.samples ? `${inferenceHealth.samples} recent results` : "Waiting for measured results"}
                {" · Median inference: "}{inferenceHealth.medianMs === null ? "not measured" : `${inferenceHealth.medianMs.toFixed(1)} ms`}
                {" · 95th percentile: "}{inferenceHealth.p95Ms === null ? "not measured" : `${inferenceHealth.p95Ms.toFixed(1)} ms`}
                {" · Processed: "}{inferenceHealth.processedFps === null ? "not measured" : `${inferenceHealth.processedFps.toFixed(1)} frames/s`}
              </p>
              <p>Measured over up to 30 recent results. Processing speed is not detection accuracy. Pose tracks may miss or duplicate a person. Person numbers are temporary tracking labels; they do not verify identity.</p>
            </details>
            {running && job === "fall" && poseCoverage !== null && <p className={styles.note}>
              Body pose visible in {poseCoverage}% of recent frames. <span role="status">{poseCoverage < 70
                ? "Detection may miss a fall. Reposition the camera so each person's full body is visible."
                : "Keep each full body in view."}</span>
            </p>}
            {(job === "custom" || (seniorSafety && scope === "guest")) && <p className={styles.note} role="status">{visualFrames} frames checked by AWS. {visualStatus || (job === "fall" ? "AWS review is optional; local detection and evidence run in this browser." : "Collecting the first four frames…")}</p>}
            <div className={styles.replay}>
              <h3>Recorded footage</h3>
              {sessionRecording?.problem && <p role="alert">{sessionRecording.problem}{running ? " Detection continues." : ""}</p>}
              <p>{session?.clips.length ? "Select a segment to replay, or open an alert to review its evidence." : sessionRecording?.state === "finalizing" ? "Finishing the recording. Available footage will appear here." : evidencePending ? "Recording the first segment. Evidence becomes playable in about 10 seconds." : session ? "No recorded footage is available for this session." : "Start a session to capture evidence. Recordings and alerts remain after stopping."}</p>
              {replay && !reviewEvent && <EvidencePlayback key={replay.url} url={replay.url}
                seek={replay.seek} videoRef={playbackRef} label="Recorded footage playback" />}
              {!!session?.clips.length && <p>Segment times are approximate offsets from session start (minutes:seconds.milliseconds).</p>}
              <div className={styles.clipList}>
                {session?.clips.map((clip) => (
                  <button key={clip.id} onClick={() => playClip(clip)}>
                    {formatEvidenceTime(clip.start)}–
                    {formatEvidenceTime(clip.start + clip.duration)}{" "}
                    {clip.saved ? " · Account saved" : ""}
                  </button>
                ))}
              </div>
              {replay && (
                <a href={replay.url} download="artae-recording.webm">
                  Download this segment
                </a>
              )}
            </div>
          </section>
          <aside className={styles.log}>
            <header>
              <div>
                <small>DETECTION LOG</small>
                <strong>Events & alerts</strong>
              </div>
              <span>{session?.events.length ?? 0}</span>
            </header>
            <div aria-live="polite">
              {session?.events.length ? (
                session.events.map((event) => (
                  <article key={event.id} className={event.reviewOnly ? styles.reviewSuggestion : undefined}>
                    <i />
                    <div>
                      <strong>{event.title}</strong>
                      <small>
                        {formatEvidenceTime(event.at)} · {event.visibility > 0 ? `Pose visibility ${Math.round(event.visibility * 100)}% · not fall confidence` : "AWS visual observation · review required"}
                      </small>
                      <span>{event.reviewOnly
                        ? "Review suggestion · this device · no caregiver alert"
                        : event.saved ? "Account alert saved" : "On-screen alert · this device"}</span>
                      {event.coordinator && (
                        <small>
                          AWS coordinator:{" "}
                          {event.coordinator === "completed"
                            ? "completed"
                            : "unavailable; local alert kept"}
                        </small>
                      )}
                      {event.summary && <p className={styles.incidentSummary}>{event.summary}</p>}
                      {event.notification?.message && <p className={styles.incidentSummary}>In-app notification: {event.notification.message}</p>}
                      {event.actions?.length ? <details className={styles.actionTrace}>
                        <summary>Agent actions</summary>
                        <ul>{Array.from(new Set(event.actions)).map((action) => <li key={action}>
                          {action === "preserve_evidence" ? "Evidence requested" : action === "notify_responder" ? "In-app alert saved" : action === "request_human_review" ? "Added to review queue" : action.replaceAll("_", " ")}
                        </li>)}</ul>
                        <p>{session.clips.some((clip) => clip.saved && recordingGapSeconds(clip, event.at) === 0)
                          ? "Account footage available for this event." : scope === "guest" ? "Evidence is kept on this device." : "Waiting for this event’s recording upload."}</p>
                      </details> : null}
                      <span>
                        {reviewing === event.id ? "Review save pending" : event.review?.status === "resolved"
                          ? event.review.outcome === "false_alarm" ? "Closed · marked as false alarm" : "Closed · reviewed"
                          : event.review?.status === "acknowledged" ? "Acknowledged · awaiting resolution" : "Needs review"}
                      </span>
                      <button
                        onClick={() => {
                          const clip = clipForEvent(session.clips, event.at);
                          if (clip) {
                            playClip(clip, Math.max(clip.start, event.at - 3));
                          } else setReplay(null);
                          setSelectedReviewId(event.id);
                        }}
                      >
                        {clipForEvent(session.clips, event.at) ? "Review footage" : "Review incident"}
                      </button>
                      {!clipForEvent(session.clips, event.at) && <small>{evidencePending ? sessionRecording?.state === "finalizing" ? "Finishing this event’s recording…" : "Recording this event’s evidence…" : "No recording is available for this event."}</small>}
                      {event.sms && <small>SMS: {event.sms.status.replaceAll("_", " ")}{event.sms.destination ? ` · ${event.sms.destination}` : ""}{event.sms.error ? ` · ${event.sms.error}` : ""}</small>}
                      <small>{reviewing === event.id ? "Saving review…" : event.review?.reviewed_at ? `Review saved ${scope === "guest" || event.reviewOnly ? "on this device" : "to account"}` : event.reviewOnly ? "Unverified motion. Inspect footage before taking action." : event.sms?.status === "accepted" ? "AWS accepted the caregiver text; carrier delivery is not guaranteed." : "Awaiting caregiver review."}</small>
                    </div>
                  </article>
                ))
              ) : (
                <div className={styles.empty}>
                  <strong>
                    {running
                      ? "Watching for your selected job"
                      : "No detections yet"}
                  </strong>
                  <p>
                    Start the sample to see events here. Open an alert to replay its footage and save a review.
                  </p>
                </div>
              )}
            </div>
          </aside>
        </div>
        </div>
        </div>
        <div className={styles.storage}>
          <strong>
            {scope === "guest"
              ? "Guest session · this browser only"
              : saving
                ? `Saving to account… ${saving} pending`
                : session?.cloud
                  ? `${session.events.filter((e) => e.saved).length} alerts saved to account`
                  : "Signed in · account saving enabled"}
          </strong>
          <span>
            {scope === "guest"
              ? "Sign in before starting for cross-device history. No email, text, or phone call is sent."
              : "Cloud footage is available once its upload succeeds. Check each event for notification delivery status."}
          </span>
          {scope !== "guest" && session && (
            <button
              disabled={saving > 0 || running}
              onClick={() => void retrySave()}
            >
              Retry account save
            </button>
          )}
          {scope !== "guest" && session?.cloud && (
            <button
              disabled={saving > 0 || running}
              onClick={() => void openSession(session, true)}
            >
              Replay account copy
            </button>
          )}
        </div>
        {problem && (
          <p className={styles.problem} role="alert">
            {problem}
          </p>
        )}
        {saveProblem && (
          <p className={styles.problem} role="alert">
            {saveProblem}
          </p>
        )}
      </section>
      <p className={styles.attribution}>
        Sample footage:{" "}
        <a href="https://www.pexels.com/video/man-walking-office-alone-4435565/">
          person video / Pexels
        </a>
        ; staged fall and daily-activity excerpts:{" "}
        <a href="https://figshare.com/articles/dataset/UMA_ADL_FALL_Dataset_zip/4214283">
          UMAFall, Eduardo Casilari and Jose A. Santoyo-Ramón
        </a>
        , <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.
        Excerpts trimmed, resized and re-encoded. No endorsement implied.
      </p>
      {scope !== "guest" && <section id="saved-agents" className={styles.history}>
        <header><h2>My agents</h2></header>
        <p>Choose a saved job, connect your video, then press Start agent. Saved does not mean it is running.</p>
        <div>{jobs.map((saved) => <button key={saved.id} disabled={running || saving > 0 || savingJob} onClick={() => {
          setJob(saved.job); setAgentName(saved.name); setSelectedAgent(saved.id); setPrompt(saved.prompt ?? "");
          setPhase(`${saved.name} selected · press Start agent`);
          document.getElementById("monitor-setup")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }}><strong>{saved.name}</strong><span>{saved.job === "custom" ? saved.prompt : saved.job === "fall" ? "Possible fall · experimental" : "Person in view"} · In-app alert</span></button>)}</div>
        {scope !== "guest" && !jobs.length && <p>Name your first agent above to save it for next time.</p>}
      </section>}
      <section id="history" className={styles.history} aria-busy={historyLoading}>
        <header>
          <h2>Past sessions</h2>
          <button
            disabled={historyLoading || !authReady || running || saving > 0 || !!reviewing}
            onClick={() => { setHistoryLoading(true); setHistoryRefresh(value => value + 1); }}
          >
            {historyLoading ? "Loading history…" : historyProblem ? "Retry history" : "Refresh history"}
          </button>
        </header>
        <p>
          Your logs remain after stopping. Guest history is private to this
          browser; sign in for account history.
        </p>
        {historyLoading && <p role="status">Loading saved sessions…</p>}
        {historyProblem && !historyLoading && <p className={styles.problem} role="alert">{historyProblem}</p>}
        {!history.length && !historyLoading && historyComplete && <p>No saved sessions yet. Your completed runs will appear here.</p>}
        <div>
          {history.map((s) => (
            <button
              disabled={running || saving > 0}
              key={s.id}
              onClick={() => void openSession(s)}
            >
              <strong>{s.name}</strong>
              <span>
                {new Date(s.createdAt).toLocaleString()} ·{" "}
                {s.events.length ? `${s.events.filter((event) => !event.reviewOnly).length} alerts · ${s.events.filter((event) => event.reviewOnly).length} review suggestions` : "No alerts"} ·{" "}
                {s.cloud ? "Account" : "This device"}
              </span>
            </button>
          ))}
        </div>
      </section>
      <dialog ref={reviewDialogRef} className={styles.reviewDialog} aria-labelledby="incident-review-title" onCancel={() => setSelectedReviewId(null)} onClose={() => setSelectedReviewId(null)}>
        {reviewEvent && <><header><div><small>INCIDENT REVIEW · {formatEvidenceTime(reviewEvent.at)}</small><h2 id="incident-review-title">{reviewEvent.title}</h2></div><button type="button" onClick={() => reviewDialogRef.current?.close()} aria-label="Close incident review">Close</button></header>
          <p>{replay ? reviewGap > 0 ? "Playback opens the nearest available segment." : "Playback starts up to three seconds before this event." : "Review the incident details and record what you observed."} {running ? "Monitoring continues while you review." : "This session has stopped; available evidence is kept."}</p>
          {reviewGap > 0 && <p className={styles.evidenceNotice} role="status"><strong>Nearby recording only.</strong> This segment’s recorded interval does not include the event timestamp (about {Math.max(1, Math.round(reviewGap * 1000))} ms gap). Review surrounding footage before deciding.</p>}
          <div className={styles.reviewBody}><div>{replay && <EvidencePlayback key={replay.url} url={replay.url}
            seek={replay.seek} videoRef={playbackRef} label="Incident evidence playback" />}
            {replay && <a href={replay.url} download="artae-evidence.webm">Download evidence segment</a>}
            {!replay && <div className={styles.evidenceNotice}>
              <p role="status">{availableReviewClip ? "A recording is now available for review." : evidencePending ? "Recording is still being prepared. You can save notes while waiting." : "No recording is available for this event."}</p>
              {availableReviewClip && <button type="button" onClick={() => playClip(availableReviewClip, Math.max(availableReviewClip.start, reviewEvent.at - 3))}>Open available footage</button>}
              <p>Saving an outcome does not verify the event or establish that footage was reviewed.</p>
            </div>}</div>
            <section><h3>Record the outcome</h3><p>{replay ? "Inspect the footage before marking the event reviewed." : "Record your observations and any follow-up in the reviewer note."} A model suggestion is not a confirmed fall.</p>
              <IncidentReviewPanel key={reviewEvent.id} event={reviewEvent} busy={reviewing !== null} draft={reviewDrafts[reviewEvent.id]} onDraft={(draft) => setReviewDrafts((drafts) => ({ ...drafts, [reviewEvent.id]: draft }))} onReview={(outcome, note, checklist) => void reviewIncident(reviewEvent, outcome, note, checklist)} onExport={() => downloadIncidentReport(reviewEvent)} />
              {reviewDrafts[reviewEvent.id] && !reviewEvent.review?.reviewed_at && <p>Draft kept while this page is open. Save an outcome to keep it in history.</p>}
              <p role="status">{reviewing === reviewEvent.id ? "Saving…" : reviewEvent.review?.status === "resolved" ? "Review complete. Your saved outcome is reflected in the event log." : reviewEvent.review?.status === "acknowledged" ? "Acknowledged. An outcome is still required." : "Awaiting your review."}</p>
              {saveProblem && <p role="alert">{saveProblem}</p>}
            </section></div></>}
      </dialog>
      <footer className={styles.attribution}><Link href="/privacy">Data & privacy</Link> · <Link href="/engineering">Engineering & evaluation</Link> · Browser monitoring is not an emergency response service.</footer>
    </main>
  );
}
