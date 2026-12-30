import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AiTask, FlintEvent } from "@flint/core";

const listeners = new Set<(e: FlintEvent) => void>();
const aiRun = vi.fn();
const aiStatus = vi.fn();
const aiRunToText = vi.fn();
const getThread = vi.fn();
const getSettings = vi.fn();
const emit = (e: FlintEvent) => act(() => listeners.forEach((l) => l(e)));

vi.mock("../../lib/api", () => ({
  flint: {
    subscribe: (l: (e: FlintEvent) => void) => { listeners.add(l); return () => listeners.delete(l); },
    aiRun: (t: AiTask) => aiRun(t),
    aiRunToText: (t: AiTask) => aiRunToText(t),
    aiStatus: () => aiStatus(),
    aiCancel: () => Promise.resolve(),
    getThread: (id: number) => getThread(id),
    getSettings: () => getSettings(),
    listThreads: () => Promise.resolve({ items: [], bundles: [], nextCursor: null }),
  },
}));

import { navStore } from "../../state/nav";
import { CatchMeUp } from "../home/CatchMeUp";
import { catchUp } from "../home/catchUpStore";
import { NeedsReply } from "../home/NeedsReply";
import { BundleSummary } from "./BundleSummary";
import { translationStore } from "./translation";
import { TRANSLATE_PROBE_DELAY_MS, ThreadTranslate } from "./ThreadTranslate";

const connected = { connected: true, enabled: true, provider: "codex", model: null, models: [] };
const spanish = "Hola Sam, gracias por enviar esto. ¿Puedes confirmar que la reunión sigue en pie para el jueves? Voy a traer las notas de la última llamada y las podemos revisar con el equipo, pero no tengo mucho tiempo.";
const sparseSpanish = "Reunión equipo jueves: revisar presupuesto anual, contratos proveedores, calendario entregas para clientes, propuesta diseño, muy importante confirmar asistencia, también enviar documentos pendientes antes viernes";
const english = "Hi Sam, thanks for sending this over. Can you please confirm that the meeting is still on for Thursday? I will bring the notes from the last call and we can go through them together with the team.";
const thread = (id: number, text: string) => ({
  id, messages: [{ id: 1, text, html: null, isFromMe: false, from: [{ name: "Ana", address: "ana@x.com" }] }],
});

beforeEach(() => {
  cleanup();
  listeners.clear();
  aiRun.mockReset().mockResolvedValue({ runId: "r1" });
  aiRunToText.mockReset();
  aiStatus.mockReset().mockResolvedValue(connected);
  getThread.mockReset();
  getSettings.mockReset().mockResolvedValue({ appearance: { avatars: "off" }, ai: { autoTranslate: true } });
  navStore.setState({ openId: null });
});

describe("ThreadTranslate", () => {
  const settled = { timeout: TRANSLATE_PROBE_DELAY_MS + 2000 };
  const state = () => translationStore.getState();

  it("starts by itself when the language is clear, says where it is, and switches back to the original", async () => {
    getThread.mockResolvedValue(thread(33, spanish));
    render(<ThreadTranslate threadId={33} />);
    expect(await screen.findByText("Translating from Spanish…", {}, settled)).toBeTruthy();
    expect(state()).toMatchObject({ threadId: 33, language: "English", shown: true });
    act(() => translationStore.setState({ asked: true, pending: 0 }));
    expect(screen.getByText("Translated from Spanish")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show in Spanish" }));
    expect(state().shown).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Show in English" }));
    expect(state().shown).toBe(true);
  });

  it("only offers when it is not sure of the language", async () => {
    getThread.mockResolvedValue(thread(34, sparseSpanish));
    render(<ThreadTranslate threadId={34} />);
    fireEvent.click(await screen.findByRole("button", { name: /translate to english/i }, settled));
    expect(state().threadId).toBe(34);
  });

  it("with automatic translation off, only offers", async () => {
    getSettings.mockResolvedValue({ appearance: { avatars: "off" }, ai: { autoTranslate: false } });
    getThread.mockResolvedValue(thread(31, spanish));
    render(<ThreadTranslate threadId={31} />);
    expect(await screen.findByRole("button", { name: /translate to english/i }, settled)).toBeTruthy();
    expect(screen.getByText(/looks like spanish/i)).toBeTruthy();
    expect(state().threadId).toBeNull();
  });

  it("offers to try again when some of it failed", async () => {
    getThread.mockResolvedValue(thread(35, spanish));
    render(<ThreadTranslate threadId={35} />);
    await screen.findByText("Translating from Spanish…", {}, settled);
    act(() => translationStore.setState({ asked: true, failed: true }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(state()).toMatchObject({ failed: false, attempt: 1 });
  });

  it("stops with its thread and waits again before the next one", async () => {
    getThread.mockImplementation((id: number) => Promise.resolve(thread(id, spanish)));
    const { rerender } = render(<ThreadTranslate threadId={36} />);
    await waitFor(() => expect(state().threadId).toBe(36), settled);
    rerender(<ThreadTranslate threadId={37} />);
    expect(state().threadId).toBeNull();
    await new Promise((r) => setTimeout(r, TRANSLATE_PROBE_DELAY_MS / 2));
    expect(getThread).not.toHaveBeenCalledWith(37);
    await waitFor(() => expect(state().threadId).toBe(37), settled);
  });

  it("stays out of the way for a thread already in the user's language", async () => {
    getThread.mockResolvedValue(thread(32, english));
    const { container } = render(<ThreadTranslate threadId={32} />);
    await waitFor(() => expect(getThread).toHaveBeenCalled(), { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 50));
    expect(container.firstChild).toBeNull();
    expect(state().threadId).toBeNull();
  });
});

describe("CatchMeUp", () => {
  it("runs from the store when it starts, then lists items that open their threads", async () => {
    render(<CatchMeUp />);
    await screen.findByRole("heading", { name: /right now/i });
    expect(aiRun).not.toHaveBeenCalled();
    const stop = catchUp.start();
    await waitFor(() => expect(aiRun).toHaveBeenCalledWith({ kind: "digest" }));
    emit({ type: "ai", chunk: { runId: "r1", type: "text", text: "Needs a reply\n- Rodney asks you to confirm Monday. [1]\nWorth knowing\n- The invoice was approved. [2]" } });
    emit({ type: "ai", chunk: { runId: "r1", type: "citations", threads: [{ threadId: 11, subject: "Agreement" }, { threadId: 12, subject: "Invoice 2291" }] } });
    emit({ type: "ai", chunk: { runId: "r1", type: "done", text: "" } });
    fireEvent.click(await screen.findByRole("button", { name: /rodney asks you to confirm monday/i }));
    expect(navStore.getState().openId).toBe(11);
    stop();
  });

  it("shows the local catch-up without the +AI tag when AI is off", async () => {
    aiStatus.mockResolvedValue({ ...connected, enabled: false });
    render(<CatchMeUp />);
    expect(await screen.findByText(/nothing new\./)).toBeTruthy();
    expect(screen.getByText("Turn on +AI to get a written brief")).toBeTruthy();
    expect(screen.queryByText("+AI")).toBeNull();
    expect(aiRun).not.toHaveBeenCalled();
  });
});

describe("NeedsReply", () => {
  const rows = [{ threadId: 5, subject: "Plan for Thursday", from: { name: "Ana Lima", address: "ana@x.com" }, date: Date.now() - 3_600_000, unreadCount: 1, reason: "question" }];

  it("lists threads that wait on an answer and opens one", async () => {
    aiRunToText.mockResolvedValue({ text: JSON.stringify(rows) });
    render(<NeedsReply now={Date.now()} />);
    fireEvent.click(await screen.findByRole("button", { name: /plan for thursday/i }));
    expect(navStore.getState().openId).toBe(5);
    expect(aiRunToText).toHaveBeenCalledWith({ kind: "needsReply" });
  });

  it("works with AI off, and renders nothing when the list is empty", async () => {
    aiStatus.mockResolvedValue({ ...connected, enabled: false });
    aiRunToText.mockResolvedValue({ text: JSON.stringify(rows) });
    const off = render(<NeedsReply now={Date.now()} />);
    expect(await screen.findByRole("button", { name: /plan for thursday/i })).toBeTruthy();
    expect(screen.queryByText("+AI")).toBeNull();
    off.unmount();
    aiRunToText.mockReset().mockResolvedValue({ text: "[]" });
    const empty = render(<NeedsReply now={Date.now()} />);
    await waitFor(() => expect(aiRunToText).toHaveBeenCalled());
    expect(empty.container.firstChild).toBeNull();
  });
});

describe("BundleSummary", () => {
  it("summarizes the bundle when opened and links bullets to threads", async () => {
    render(<BundleSummary category="notifications" />);
    fireEvent.click(await screen.findByRole("button", { name: /summarize notifications/i }));
    await waitFor(() => expect(aiRun).toHaveBeenCalledWith({ kind: "summarizeBundle", category: "notifications" }));
    emit({ type: "ai", chunk: { runId: "r1", type: "text", text: "- Your order shipped. [1]\nThe rest is routine." } });
    emit({ type: "ai", chunk: { runId: "r1", type: "citations", threads: [{ threadId: 21, subject: "Order shipped" }] } });
    emit({ type: "ai", chunk: { runId: "r1", type: "done", text: "" } });
    fireEvent.click(await screen.findByRole("button", { name: /your order shipped/i }));
    expect(navStore.getState().openId).toBe(21);
  });

  it("is hidden while AI is not connected", async () => {
    aiStatus.mockResolvedValue({ ...connected, connected: false });
    const { container } = render(<BundleSummary category="newsletters" />);
    await waitFor(() => expect(aiStatus).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(container.firstChild).toBeNull();
  });
});
