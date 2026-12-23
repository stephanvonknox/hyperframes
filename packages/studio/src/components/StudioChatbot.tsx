import { useState } from "react";
import { studioApiFetch } from "../utils/studioApiFetch";
import { chatMediaImportIntent } from "./chatMediaImport";
import {
  changedTimelineClips,
  rollbackChatProject,
  type ChatProjectSnapshot,
} from "./chatEditTransaction";
import {
  currentClipHandle,
  currentSplitHandle,
  parseToolArguments,
  TIMELINE_WRITE_TOOLS,
  toolsForInstruction,
  WRITE_TOOLS,
  type LookClipHandle,
} from "./chatbotToolPolicy";
import { independentlyReviewRenderedEdit } from "./chatVideoReview";
import {
  formatMotionReview,
  reviewProjectMotion,
  type MotionReviewReport,
} from "./projectMotionReview";
import { auditMotionScene, type SceneClip } from "./motionSceneAudit";
import { StudioChatbotPanel } from "./StudioChatbotPanel";

interface Message {
  role: "user" | "assistant";
  text: string;
}

interface ChatTool {
  name: string;
  description?: string;
  inputSchema?: object;
  execute: (input: object) => Promise<unknown>;
}

declare global {
  interface Window {
    __hyperframesImportMedia?: (files: File[], addToTimeline?: boolean) => Promise<string[]>;
  }
}

export function StudioChatbot() {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [isWorking, setIsWorking] = useState(false);
  const [workStatus, setWorkStatus] = useState("");
  const [isImporting, setIsImporting] = useState(false);
  const [importPending, setImportPending] = useState(false);
  const [importToTimeline, setImportToTimeline] = useState(false);
  const [pendingImportInstruction, setPendingImportInstruction] = useState("");
  const [motionReview, setMotionReview] = useState<MotionReviewReport | null>(null);

  async function runMotionReview(): Promise<void> {
    if (isWorking || isImporting) return;
    setIsWorking(true);
    setMotionReview(null);
    setWorkStatus("Reviewing the full timeline…");
    try {
      const tools = window.__hyperframesStudioTools ?? [];
      const report = await reviewProjectMotion(tools, (done, total) => {
        setWorkStatus(`Reviewing frame ${done} of ${total}…`);
      });
      setMotionReview(report);
      setMessages((current) => [
        ...current,
        { role: "assistant", text: formatMotionReview(report) },
      ]);
    } catch (error) {
      setMessages((current) => [
        ...current,
        {
          role: "assistant",
          text: `Motion review failed: ${error instanceof Error ? error.message : "unknown error"}`,
        },
      ]);
    } finally {
      setIsWorking(false);
      setWorkStatus("");
    }
  }

  async function applyReviewedMotion(): Promise<void> {
    const action = motionReview?.action;
    if (!action || isWorking || isImporting) return;
    setIsWorking(true);
    setWorkStatus("Applying reviewed motion…");
    try {
      const tools = window.__hyperframesStudioTools ?? [];
      const run = async (name: string, input: object): Promise<Record<string, unknown>> => {
        const tool = tools.find((item) => item.name === name);
        if (!tool) throw new Error(`${name} is unavailable.`);
        return (await tool.execute(input)) as Record<string, unknown>;
      };
      const look = await run("studio_look", { limit: 200 });
      const clip = (
        look.clips as { id?: string; handle?: string; start?: number }[] | undefined
      )?.find((item) => item.id === action.clipId);
      if (!clip?.handle || typeof clip.start !== "number")
        throw new Error("The reviewed clip is no longer available. Run the review again.");
      const sceneAudit = await auditMotionScene(
        tools,
        (look.clips as SceneClip[] | undefined) ?? [],
        Number(look.duration) || 0,
      );
      if (!sceneAudit.complete)
        throw new Error("The rendered layout could not be checked. Run the review again.");
      if (sceneAudit.overlaps.length > 0)
        throw new Error("Text still overlaps. Correct the layout before adding motion.");
      if (sceneAudit.animatedIds.includes(action.clipId))
        throw new Error("This clip already has motion. Review it before adding another animation.");
      await run("studio_seek", { time: clip.start + 0.1 });
      const before = await run("studio_inspect", { handle: clip.handle });
      if (before.ok !== true)
        throw new Error("The target could not be inspected. Run the review again.");
      const priorCount = Array.isArray(before.animations) ? before.animations.length : 0;
      if (priorCount > 0)
        throw new Error("This clip already has motion. Review it before adding another animation.");
      const result = await run("studio_add_animation", {
        handle: clip.handle,
        method: "fromTo",
        preset: action.preset,
        duration: action.duration,
      });
      if (result.ok !== true)
        throw new Error(
          typeof result.reason === "string" ? result.reason : "The animation could not be applied.",
        );
      try {
        let verified = false;
        for (let attempt = 0; attempt < 6; attempt += 1) {
          const current = await run("studio_inspect", { handle: clip.handle });
          if (
            current.ok === true &&
            Array.isArray(current.animations) &&
            current.animations.length > priorCount
          ) {
            verified = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
        if (!verified) throw new Error("The saved animation could not be confirmed.");
        setWorkStatus("Checking every affected frame for text collisions…");
        const after = await auditMotionScene(
          tools,
          (look.clips as SceneClip[] | undefined) ?? [],
          Number(look.duration) || 0,
          {
            start: clip.start,
            end: clip.start + action.duration + 0.1,
          },
        );
        if (!after.complete)
          throw new Error(
            `Rendered verification covered ${after.inspectedTimes} of ${after.expectedTimes} frames.`,
          );
        if (after.overlaps.length > 0) {
          const first = after.overlaps[0]!;
          throw new Error(
            `${first.first} and ${first.second} overlap at ${first.time.toFixed(2)}s.`,
          );
        }
        setMessages((current) => [
          ...current,
          {
            role: "assistant",
            text: `Applied ${action.preset} to ${action.clipId} at ${clip.start!.toFixed(1)}s. The saved animation and ${after.inspectedTimes} rendered frames were verified without text collisions.`,
          },
        ]);
      } catch (verificationError) {
        const undo = await run("studio_undo", {});
        if (undo.ok !== true)
          throw new Error(
            `The new animation failed verification and automatic undo failed: ${typeof undo.reason === "string" ? undo.reason : "unknown reason"}`,
          );
        const restored = await run("studio_inspect", { handle: clip.handle });
        if (
          restored.ok !== true ||
          !Array.isArray(restored.animations) ||
          restored.animations.length !== priorCount
        ) {
          throw new Error(
            "The new animation failed verification; undo ran but the original animation count could not be confirmed.",
          );
        }
        throw new Error(
          `The new animation failed verification and was undone: ${verificationError instanceof Error ? verificationError.message : "unknown reason"}`,
        );
      }
    } catch (error) {
      setMessages((current) => [
        ...current,
        {
          role: "assistant",
          text: `Reviewed motion was not applied: ${error instanceof Error ? error.message : "unknown error"}`,
        },
      ]);
    } finally {
      setIsWorking(false);
      setWorkStatus("");
    }
  }

  async function sendInstruction(continuation?: {
    text: string;
    addUserMessage?: boolean;
    allowDuringImport?: boolean;
    projectBaseline?: ChatProjectSnapshot;
  }): Promise<void> {
    const text = continuation?.text ?? draft.trim();
    if (!text || isWorking || (isImporting && !continuation?.allowDuringImport)) return;
    if (continuation?.addUserMessage !== false) {
      setDraft("");
      setMessages((current) => [...current, { role: "user", text }]);
    }
    setIsWorking(true);
    setWorkStatus("Thinking…");
    let activeTools: ChatTool[] = [];
    let rollbackBaseline = continuation?.projectBaseline;
    const completedWrites: string[] = [];
    try {
      const tools = (
        window as unknown as {
          __hyperframesStudioTools?: ChatTool[];
        }
      ).__hyperframesStudioTools;
      activeTools = tools ?? [];
      const currentProject = text.match(/what is the current project\??$/i);
      if (tools && currentProject) {
        setWorkStatus("Checking the active project…");
        const look = tools.find((tool) => tool.name === "studio_look");
        if (!look) throw new Error("Studio inspection is unavailable.");
        const state = (await look.execute({ limit: 1 })) as {
          ok?: boolean;
          projectId?: string;
          compositionPath?: string | null;
        };
        if (state.ok === false || !state.projectId)
          throw new Error("The active project could not be inspected.");
        setMessages((current) => [
          ...current,
          {
            role: "assistant",
            text: `The active project is ${state.projectId}${state.compositionPath ? ` (${state.compositionPath})` : ""}.`,
          },
        ]);
        return;
      }
      const importIntent = chatMediaImportIntent(text);
      if (!continuation && importIntent.needsFileSelection) {
        const addToTimeline = importIntent.addToTimeline;
        setImportPending(true);
        setImportToTimeline(addToTimeline);
        setPendingImportInstruction(addToTimeline ? text : "");
        setMessages((current) => [
          ...current,
          {
            role: "assistant",
            text: addToTimeline
              ? "Choose the source video or other media. I’ll import it, visually survey the source, and continue the edit."
              : "Choose the media files to add to this project’s assets.",
          },
        ]);
        return;
      }
      if (!tools?.length) {
        throw new Error(
          "Studio action tools are unavailable. Reload the Studio project and try again.",
        );
      }
      const conversation: Array<Record<string, unknown>> = [{ role: "user", content: text }];
      let projectObserved = false;
      const observedHandles = new Set<string>();
      let observedClips: LookClipHandle[] = [];
      const inspectedHandles = new Set<string>();
      const lookTool = tools.find((tool) => tool.name === "studio_look");
      if (!lookTool) throw new Error("Project inspection is unavailable in this Studio session.");
      setWorkStatus("Checking the active project…");
      const initialLook = (await lookTool.execute({ limit: 200 })) as {
        ok?: boolean;
        reason?: string;
        elements?: Array<{ handle?: unknown }>;
        clips?: Array<{ handle?: unknown }>;
        projectId?: string | null;
        compositionPath?: string | null;
        clipsTruncated?: boolean;
      };
      if (initialLook.ok === false) {
        throw new Error(initialLook.reason || "The active project could not be inspected.");
      }
      if (!rollbackBaseline) rollbackBaseline = initialLook as ChatProjectSnapshot;
      projectObserved = true;
      for (const item of [...(initialLook.elements ?? []), ...(initialLook.clips ?? [])]) {
        if (typeof item.handle === "string") observedHandles.add(item.handle);
      }
      observedClips = (initialLook.clips ?? []) as LookClipHandle[];
      const initialLookCallId = "client-look-initial";
      conversation.push(
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: initialLookCallId,
              type: "function",
              function: { name: "studio_look", arguments: JSON.stringify({ limit: 30 }) },
            },
          ],
        },
        {
          role: "tool",
          tool_call_id: initialLookCallId,
          name: "studio_look",
          content: JSON.stringify(initialLook),
        },
      );
      let result: {
        reply?: string;
        error?: string;
        toolCalls?: Array<{ id: string; function: { name: string; arguments: string } }>;
        assistantMessage?: Record<string, unknown>;
      } = {};
      let completed = false;
      let latestReview = "";
      let latestProjectLook: ChatProjectSnapshot = {};
      const selectedTools = toolsForInstruction(text, tools);
      // Each planning response consumes provider quota. Keep a single edit bounded
      // so exhausted providers stop cleanly and the checkpoint can be restored.
      for (let round = 0; round < 8; round += 1) {
        setWorkStatus(round === 0 ? "Thinking…" : "Planning the next action…");
        const exposedTools = selectedTools.map(({ name, description, inputSchema }) => ({
          type: "function",
          function: {
            name,
            description,
            parameters: inputSchema ?? { type: "object", properties: {} },
          },
        }));
        const slowRequestTimer = window.setTimeout(
          () => setWorkStatus("Still waiting for the assistant…"),
          12_000,
        );
        let response: Response;
        try {
          response = await studioApiFetch("/api/chat", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ message: text, messages: conversation, tools: exposedTools }),
            signal: AbortSignal.timeout(90_000),
          });
        } finally {
          window.clearTimeout(slowRequestTimer);
        }
        result = (await response.json()) as typeof result;
        if (!response.ok) throw new Error(result.error || "Chat request failed");
        const calls = result.toolCalls ?? [];
        if (calls.length === 0) {
          completed = true;
          break;
        }
        conversation.push(
          result.assistantMessage ?? {
            role: "assistant",
            content: result.reply ?? "",
            tool_calls: calls,
          },
        );
        const toolMessages: Array<Record<string, unknown>> = [];
        const pendingVerifications: Array<{ id: string; toolName: string; args: object }> = [];
        for (const call of calls) {
          const tool = tools.find((candidate) => candidate.name === call.function.name);
          if (!tool) {
            toolMessages.push({
              role: "tool",
              tool_call_id: call.id,
              name: call.function.name,
              content: JSON.stringify({
                ok: false,
                kind: "unsupported",
                reason: "This action is unavailable in the current Studio session.",
              }),
            });
            continue;
          }
          setWorkStatus(
            `Applying ${call.function.name.replace(/^studio_/, "").replaceAll("_", " ")}…`,
          );
          let output: unknown;
          let args: object = {};
          try {
            args = parseToolArguments(call.function.arguments);
            let handle = (args as { handle?: unknown }).handle;
            if (
              TIMELINE_WRITE_TOOLS.has(call.function.name) &&
              call.function.name !== "studio_undo" &&
              call.function.name !== "studio_redo" &&
              typeof handle === "string" &&
              (!observedHandles.has(handle) || call.function.name === "studio_split_clip")
            ) {
              const splitTime = (args as { time?: unknown }).time;
              const resolvedHandle =
                call.function.name === "studio_split_clip" && typeof splitTime === "number"
                  ? currentSplitHandle(handle, splitTime, observedClips)
                  : currentClipHandle(handle, observedClips);
              if (resolvedHandle) {
                args = { ...args, handle: resolvedHandle };
                handle = resolvedHandle;
              }
            }
            if (WRITE_TOOLS.has(call.function.name) && !projectObserved) {
              output = {
                ok: false,
                kind: "precondition",
                reason: "Inspect the active project with studio_look before editing.",
              };
            } else if (
              WRITE_TOOLS.has(call.function.name) &&
              !TIMELINE_WRITE_TOOLS.has(call.function.name) &&
              (typeof handle !== "string" || !inspectedHandles.has(handle))
            ) {
              output = {
                ok: false,
                kind: "precondition",
                reason: "Inspect this exact element with studio_inspect before editing it.",
              };
            } else if (
              WRITE_TOOLS.has(call.function.name) &&
              typeof handle === "string" &&
              !observedHandles.has(handle)
            ) {
              output = {
                ok: false,
                kind: "precondition",
                reason: "Use a current handle returned by studio_look before editing.",
              };
            } else {
              output = await tool.execute(args);
            }
          } catch (error) {
            output = {
              ok: false,
              kind: "execution_error",
              reason: error instanceof Error ? error.message : "Studio action failed.",
            };
          }
          if ((output as { ok?: boolean }).ok !== false) {
            if (call.function.name === "studio_look") {
              projectObserved = true;
              observedHandles.clear();
              inspectedHandles.clear();
              const state = output as {
                elements?: Array<{ handle?: unknown }>;
                clips?: Array<{ handle?: unknown }>;
                duration?: number;
              };
              latestProjectLook = state as typeof latestProjectLook;
              for (const item of [...(state.elements ?? []), ...(state.clips ?? [])]) {
                if (typeof item.handle === "string") observedHandles.add(item.handle);
              }
              observedClips = (state.clips ?? []) as LookClipHandle[];
            }
            if (call.function.name === "studio_inspect") {
              const handle = (args as { handle?: unknown }).handle;
              if (typeof handle === "string") inspectedHandles.add(handle);
            }
          }
          toolMessages.push({
            role: "tool",
            tool_call_id: call.id,
            name: call.function.name,
            content: JSON.stringify(output),
          });
          if (WRITE_TOOLS.has(call.function.name) && (output as { ok?: boolean }).ok !== false) {
            completedWrites.push(call.function.name);
            const handle = (args as { handle?: unknown }).handle;
            const verifierName = TIMELINE_WRITE_TOOLS.has(call.function.name)
              ? "studio_look"
              : "studio_inspect";
            pendingVerifications.push({
              id: `${call.id}-verify`,
              toolName: verifierName,
              args:
                verifierName === "studio_look"
                  ? { limit: 100 }
                  : typeof handle === "string"
                    ? { handle }
                    : {},
            });
          }
        }
        conversation.push(...toolMessages);
        if (pendingVerifications.length) {
          conversation.push({
            role: "assistant",
            content: null,
            tool_calls: pendingVerifications.map(({ id, toolName, args }) => ({
              id,
              type: "function",
              function: { name: toolName, arguments: JSON.stringify(args) },
            })),
          });
          for (const verificationCall of pendingVerifications) {
            let verification: unknown;
            try {
              const verifier = tools.find(
                (candidate) => candidate.name === verificationCall.toolName,
              );
              if (!verifier) throw new Error(`${verificationCall.toolName} is unavailable.`);
              verification = await verifier.execute(verificationCall.args);
              if (
                verificationCall.toolName === "studio_look" &&
                (verification as { ok?: boolean }).ok !== false
              ) {
                latestProjectLook = verification as typeof latestProjectLook;
              }
            } catch (error) {
              verification = {
                ok: false,
                kind: "verification_error",
                reason: error instanceof Error ? error.message : "Readback failed.",
              };
            }
            conversation.push({
              role: "tool",
              tool_call_id: verificationCall.id,
              name: verificationCall.toolName,
              content: JSON.stringify(verification),
            });
          }
        }
      }
      if (completed && completedWrites.length > 0) {
        setWorkStatus("Independently reviewing rendered frames…");
        const changedClips = changedTimelineClips(rollbackBaseline, latestProjectLook);
        const reviewLook = {
          ...latestProjectLook,
          clips: (changedClips.length ? changedClips : (latestProjectLook.clips ?? [])).filter(
            (clip): clip is typeof clip & { start: number; duration: number } =>
              Number.isFinite(clip.start) && Number.isFinite(clip.duration),
          ),
        };
        try {
          latestReview = await independentlyReviewRenderedEdit(tools, reviewLook, text);
        } catch (error) {
          latestReview = `Rendered-frame review could not be completed: ${error instanceof Error ? error.message : "unknown review error"}.`;
        }
        conversation.push({
          role: "user",
          content: `Independent rendered-frame review (audio was not reviewed):\n${latestReview}\n\nCorrect concrete, fixable issues in the edit, then verify the project state. Do not claim issues are fixed unless readback confirms them.`,
        });
        completed = false;
        for (let round = 0; round < 3; round += 1) {
          setWorkStatus("Addressing the visual review…");
          const exposedTools = selectedTools.map(({ name, description, inputSchema }) => ({
            type: "function",
            function: {
              name,
              description,
              parameters: inputSchema ?? { type: "object", properties: {} },
            },
          }));
          const response = await studioApiFetch("/api/chat", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ message: text, messages: conversation, tools: exposedTools }),
            signal: AbortSignal.timeout(90_000),
          });
          result = (await response.json()) as typeof result;
          if (!response.ok) throw new Error(result.error || "Review correction request failed.");
          const calls = result.toolCalls ?? [];
          if (!calls.length) {
            completed = true;
            break;
          }
          conversation.push(
            result.assistantMessage ?? {
              role: "assistant",
              content: result.reply ?? "",
              tool_calls: calls,
            },
          );
          for (const call of calls) {
            const tool = tools.find((candidate) => candidate.name === call.function.name);
            let output: unknown;
            let args: object = {};
            try {
              if (!tool) throw new Error("Review correction tool is unavailable.");
              args = parseToolArguments(call.function.arguments);
              const handle = (args as { handle?: unknown }).handle;
              if (WRITE_TOOLS.has(call.function.name) && !projectObserved) {
                throw new Error("Inspect the active project before applying a review correction.");
              }
              if (
                WRITE_TOOLS.has(call.function.name) &&
                typeof handle === "string" &&
                !observedHandles.has(handle)
              ) {
                throw new Error(
                  "The review correction used a handle that was not read back from the project.",
                );
              }
              if (
                WRITE_TOOLS.has(call.function.name) &&
                !TIMELINE_WRITE_TOOLS.has(call.function.name) &&
                (typeof handle !== "string" || !inspectedHandles.has(handle))
              ) {
                throw new Error("Inspect the exact element before applying a review correction.");
              }
              output = await tool.execute(args);
              if (
                call.function.name === "studio_look" &&
                (output as { ok?: boolean }).ok !== false
              ) {
                latestProjectLook = output as typeof latestProjectLook;
                observedHandles.clear();
                inspectedHandles.clear();
                const state = output as {
                  elements?: Array<{ handle?: unknown }>;
                  clips?: Array<{ handle?: unknown }>;
                  clipsTruncated?: boolean;
                };
                for (const item of [...(state.elements ?? []), ...(state.clips ?? [])]) {
                  if (typeof item.handle === "string") observedHandles.add(item.handle);
                }
                observedClips = (state.clips ?? []) as LookClipHandle[];
              }
              if (call.function.name === "studio_inspect") {
                const inspectedHandle = (args as { handle?: unknown }).handle;
                if (typeof inspectedHandle === "string") inspectedHandles.add(inspectedHandle);
              }
              if (WRITE_TOOLS.has(call.function.name) && (output as { ok?: boolean }).ok !== false)
                completedWrites.push(call.function.name);
            } catch (error) {
              output = {
                ok: false,
                reason: error instanceof Error ? error.message : "Correction failed.",
              };
            }
            conversation.push({
              role: "tool",
              tool_call_id: call.id,
              name: call.function.name,
              content: JSON.stringify(output),
            });
          }
        }
        if (completed && completedWrites.length > 0) {
          const finalLookTool = tools.find((tool) => tool.name === "studio_look");
          if (finalLookTool)
            latestProjectLook = (await finalLookTool.execute({
              limit: 100,
            })) as typeof latestProjectLook;
          const changedClips = changedTimelineClips(rollbackBaseline, latestProjectLook);
          const reviewLook = {
            ...latestProjectLook,
            clips: (changedClips.length ? changedClips : (latestProjectLook.clips ?? [])).filter(
              (clip): clip is typeof clip & { start: number; duration: number } =>
                Number.isFinite(clip.start) && Number.isFinite(clip.duration),
            ),
          };
          try {
            latestReview = await independentlyReviewRenderedEdit(tools, reviewLook, text);
          } catch (error) {
            latestReview = `Follow-up rendered review failed: ${error instanceof Error ? error.message : "unknown review error"}.`;
          }
        }
      }
      if (!completed) {
        let recovery = "";
        if (rollbackBaseline) {
          const rollback = await rollbackChatProject(
            activeTools,
            rollbackBaseline,
            completedWrites,
          );
          recovery = rollback.restored
            ? ` ${rollback.message}`
            : ` Automatic recovery could not verify the original timeline: ${rollback.message}`;
        }
        setMessages((current) => [
          ...current,
          {
            role: "assistant",
            text: `I reached the action limit before I could confirm the final result.${recovery}`,
          },
        ]);
      } else if (!result.reply) {
        throw new Error(result.error || "Chat request failed");
      } else {
        setMessages((current) => [
          ...current,
          {
            role: "assistant",
            text: `${result.reply!}${latestReview ? `\n\nIndependent visual review: ${latestReview}` : ""}`,
          },
        ]);
      }
    } catch (error) {
      const timedOut = error instanceof DOMException && error.name === "TimeoutError";
      let recovery = "";
      if (rollbackBaseline && activeTools.length) {
        try {
          const result = await rollbackChatProject(activeTools, rollbackBaseline, completedWrites);
          recovery = result.restored
            ? `\n\nI restored the pre-edit timeline after the run failed. ${result.message}`
            : `\n\nAutomatic recovery could not verify the original timeline: ${result.message}`;
        } catch (rollbackError) {
          recovery = `\n\nAutomatic recovery failed: ${rollbackError instanceof Error ? rollbackError.message : "unknown recovery error"}. Check the timeline before continuing.`;
        }
      }
      setMessages((current) => [
        ...current,
        {
          role: "assistant",
          text: `${
            timedOut
              ? "The assistant took too long to respond. Check the project before retrying."
              : error instanceof Error
                ? error.message
                : "The assistant request failed. Please try again."
          }${recovery}`,
        },
      ]);
    } finally {
      setIsWorking(false);
      setWorkStatus("");
    }
  }

  return (
    <StudioChatbotPanel
      open={open}
      setOpen={setOpen}
      draft={draft}
      setDraft={setDraft}
      messages={messages}
      setMessages={setMessages}
      isWorking={isWorking}
      workStatus={workStatus}
      isImporting={isImporting}
      importPending={importPending}
      importToTimeline={importToTimeline}
      setImportToTimeline={setImportToTimeline}
      pendingImportInstruction={pendingImportInstruction}
      setImportPending={setImportPending}
      setIsImporting={setIsImporting}
      setWorkStatus={setWorkStatus}
      setPendingImportInstruction={setPendingImportInstruction}
      sendInstruction={sendInstruction}
      runMotionReview={runMotionReview}
      createMotionGraphic={
        motionReview?.canGenerate && motionReview.action ? applyReviewedMotion : null
      }
    />
  );
}
