import { describe, expect, it } from "vitest";
import type { BrowserEvent, BrowserSession } from "./browser-sessions";
import { buildIncidentReport, renderIncidentReportHtml } from "./incident-report";

const session: BrowserSession = {
  id: "session-1",
  scope: "guest",
  name: "Hallway",
  job: "fall",
  createdAt: "2026-09-26T12:00:00Z",
  events: [],
  clips: [
    { id: "before", start: 0, duration: 5, width: 640, height: 480 },
    { id: "incident-clip", start: 5, duration: 10, width: 1280, height: 720, blob: new Blob(["recording"]) },
    { id: "later", start: 20, duration: 5, width: 640, height: 480, url: "https://example.invalid/private?token=secret" },
  ],
};
const event: BrowserEvent = {
  id: "event-1",
  at: 8,
  title: "Possible fall — please review",
  visibility: 0.8,
  review: { status: "resolved", outcome: "false_alarm", reviewed_at: "2026-09-26T12:04:00Z" },
  coordinator: "completed",
  summary: "A person changed posture.",
  actions: ["preserve_evidence", "request_human_review"],
  evidence: { status: "saved", recording_ids: ["incident-clip", "missing"], start_seconds: 5, end_seconds: 15 },
};

describe("incident report", () => {
  it("excludes invalid requested recording intervals without converting them to zero", () => {
    for (const [start, duration] of [[0, Infinity], [5, -1], [5, 0], [-1, 7], [NaN, 4], [0, NaN], [Number.MAX_VALUE, Number.MAX_VALUE]]) {
      const bad = { ...session.clips[1], id: "bad", start, duration };
      const report = buildIncidentReport({ ...session, clips: [bad] }, {
        ...event, at: 5, evidence: { status: "saved", recording_ids: ["bad"], start_seconds: 0, end_seconds: 10 },
      });
      expect(report.evidence.playback).toBeNull();
      expect(report.evidence.clips).toEqual([]);
      expect(report.evidence.requestedRecordingIds).toEqual(["bad"]);
      expect(renderIncidentReportHtml(report)).toContain("Recording entries with invalid timing were excluded");
      expect(report.limitations).not.toContain("At least one requested recording was not found in this session snapshot.");
    }
  });
  it("keeps valid requested metadata and playback when another interval is invalid", () => {
    const report = buildIncidentReport({ ...session, clips: [
      { ...session.clips[1], id: "invalid", duration: Infinity }, ...session.clips,
    ] }, event);
    expect(report.evidence.clips.map(clip => clip.id)).toEqual(["incident-clip"]);
    expect(report.evidence.playback?.clipId).toBe("incident-clip");
    expect(report.limitations).toContain("At least one requested recording was not found in this session snapshot.");
  });
  it("preserves separate event tracks at the same timestamp without assigning a person identity", () => {
    const events = [2, 4].map(personTrackId => ({ ...event, id: `event-${personTrackId}`, personTrackId }));
    const reports = events.map(item => buildIncidentReport({ ...session, events }, item));
    expect(reports.map(report => report.event.personTrackId)).toEqual([2, 4]);
    expect(reports[0].evidence.playback?.clipId).toBe(reports[1].evidence.playback?.clipId);
    for (const report of reports) {
      const html = renderIncidentReportHtml(report);
      expect(html).toContain(`<dt>Session track</dt><dd>Track ${report.event.personTrackId}</dd>`);
      expect(html).toContain("may switch between people");
      expect(html).toContain("They do not identify a person");
    }
  });

  it("leaves legacy and invalid tracks unavailable instead of guessing from the title", () => {
    for (const personTrackId of [undefined, 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      const report = buildIncidentReport(session, { ...event, title: "Possible fall · person 7", personTrackId });
      expect(report.event.personTrackId).toBeNull();
      expect(renderIncidentReportHtml(report)).toContain("<dt>Session track</dt><dd>Unavailable</dd>");
    }
  });

  it("keeps the stored track label on a device-only motion suggestion", () => {
    const report = buildIncidentReport(session, { ...event, personTrackId: 3, reviewOnly: true });
    expect(report.event.personTrackId).toBe(3);
    expect(report.session.storage).toBe("device");
    expect(report.provenance.detection).toContain("device-only motion review suggestion");
  });

  it("includes the review player's nearby segment and discloses a recording gap", () => {
    const report = buildIncidentReport({ ...session, clips: [
      { id: "before-gap", start: 0, duration: 9.96, width: 640, height: 480, url: "blob:before" },
      { id: "after-gap", start: 10.03, duration: 9.9, width: 640, height: 480, url: "blob:after" },
    ] }, { ...event, at: 10, evidence: undefined });
    expect(report.evidence.clips.map(clip => clip.id)).toEqual(["after-gap"]);
    expect(report.evidence.playback).toMatchObject({ clipId: "after-gap", match: "nearby_segment" });
    expect(report.evidence.playback?.gapSeconds).toBeCloseTo(0.03);
    const html = renderIncidentReportHtml(report);
    expect(html).toContain("approximately 30 ms");
    expect(html).toContain("does not contain the event timestamp");
    expect(html).not.toContain("No matching clip metadata");
    expect(html).not.toContain("blob:after");
  });

  it("prefers containing playback and does not claim a gap at a shared boundary", () => {
    const report = buildIncidentReport({ ...session, clips: [
      { id: "containing", start: 0.1, duration: 0.2, width: 640, height: 480, url: "blob:exact" },
      { id: "nearby", start: 0.33, duration: 9.9, width: 640, height: 480, url: "blob:nearby" },
    ] }, { ...event, at: 0.1 + 0.2, evidence: undefined });
    expect(report.evidence.clips.map(clip => clip.id)).toEqual(["containing"]);
    expect(report.evidence.playback).toEqual({ clipId: "containing", match: "contains_event", gapSeconds: 0 });
    expect(renderIncidentReportHtml(report)).not.toContain("does not contain the event timestamp");
  });

  it("keeps larger gaps missing and does not describe metadata-only footage as playable", () => {
    const report = buildIncidentReport({ ...session, clips: [
      { id: "too-far", start: 0, duration: 9, width: 640, height: 480, url: "blob:far" },
      { id: "metadata", start: 10.03, duration: 9.9, width: 640, height: 480 },
    ] }, { ...event, at: 10, evidence: undefined });
    expect(report.evidence.clips).toEqual([]);
    expect(report.evidence.playback).toBeNull();
    expect(renderIncidentReportHtml(report)).toContain("No matching clip metadata");
  });

  it("uses review data and related clip metadata without embedding unrelated footage", () => {
    const report = buildIncidentReport(session, event, {
      generatedAt: "2026-09-26T13:00:00Z",
      reviewerNote: "Observed normal sitting.",
      checklistText: "1. Contact site lead\n2. Record decision",
    });
    expect(report.event.occurredAt).toBe("2026-09-26T12:00:08.000Z");
    expect(report.event.timestampSource).toBe("session_offset");
    expect(report.review).toMatchObject({ status: "resolved", outcome: "false_alarm", reviewerNote: "Observed normal sitting." });
    expect(report.evidence.clips.map((clip) => clip.id)).toEqual(["incident-clip"]);
    expect(report.evidence.clips[0]).toMatchObject({
      startedAt: "2026-09-26T12:00:05.000Z",
      endedAt: "2026-09-26T12:00:15.000Z",
      availability: "browser",
    });
    expect(report.limitations).toContain("At least one requested recording was not found in this session snapshot.");
    const html = renderIncidentReportHtml(report);
    expect(html).toContain("Resolved — false alarm");
    expect(html).toContain("Organization supplied checklist");
    expect(html).toContain("completion is not recorded");
    expect(html).not.toContain("https://example.invalid");
    expect(html).not.toContain("<video");
    expect(session.clips[1].blob).toBeInstanceOf(Blob);
  });

  it("keeps an unreviewed event open and reports missing time and evidence", () => {
    const report = buildIncidentReport(
      { ...session, createdAt: "invalid", clips: [] },
      { ...event, at: Number.NaN, occurredAt: "invalid", review: undefined, evidence: undefined },
    );
    expect(report.event.occurredAt).toBeNull();
    expect(report.event.timestampSource).toBe("unavailable");
    expect(report.review).toMatchObject({ status: "open", outcome: null, reviewedAt: null });
    expect(report.evidence.clips).toEqual([]);
    expect(renderIncidentReportHtml(report)).toContain("Open — human review required");
    expect(report.limitations).toContain("The event's absolute time could not be verified from stored timestamps.");
  });

  it("escapes reviewer, session, event, checklist, and summary text in printable HTML", () => {
    const payload = '<img src=x onerror="alert(1)"> & \'quoted\'';
    const report = buildIncidentReport(
      { ...session, id: payload, name: payload },
      { ...event, id: payload, title: payload, summary: payload, actions: [payload] },
      { reviewerNote: payload, checklistText: payload, generatedAt: "2026-09-26T13:00:00Z" },
    );
    const html = renderIncidentReportHtml(report);
    expect(html).not.toContain(payload);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;quoted&#39;");
    expect(html).not.toContain("<script");
  });

  it("prefers a stored event timestamp over a derived session offset", () => {
    const report = buildIncidentReport(session, { ...event, occurredAt: "2026-09-26T12:01:00Z" });
    expect(report.event.occurredAt).toBe("2026-09-26T12:01:00.000Z");
    expect(report.event.timestampSource).toBe("event");
  });

  it("identifies a review suggestion as device-only even in an account session", () => {
    const report = buildIncidentReport(
      { ...session, scope: "account-1" },
      { ...event, reviewOnly: true, detectionSource: "pose_window_v1", saved: false },
    );
    expect(report.session.storage).toBe("device");
    expect(report.provenance.detection).toContain("PoseWindowLogistic/v1");
    expect(report.limitations).toContain(
      "This was a device-only motion review suggestion. No caregiver alert was sent for this suggestion.",
    );
  });

  it("records agreement when both fall rules flag the same motion", () => {
    const report = buildIncidentReport(session, {
      ...event, detectionSource: "temporal_and_pose_window",
    });
    expect(report.provenance.detection).toContain("fall-v2");
    expect(report.provenance.detection).toContain("PoseWindowLogistic/v1");
  });
});
