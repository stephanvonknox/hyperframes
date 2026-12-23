import { useCallback, useEffect, useMemo } from "react";
import { useDomEditActionsContext, useDomEditSelectionContext } from "../contexts/DomEditContext";
import { useStudioShellContext } from "../contexts/StudioContext";
import { useTimelineEditContextOptional } from "../contexts/TimelineEditContext";
import { usePlayerStore } from "../player";
import { useStudioAgentTools, type StudioAgentToolsDeps } from "./useStudioAgentTools";
import type { StudioLookSnapshot } from "./tools/lookTools";
import { dragOffsetForAbsoluteMove } from "./tools/transformTools";
import { agentPreview } from "./agentPreview";
import { studioEditLifecycle } from "./writeCoordinator";
import type { DomEditSelection } from "../components/editor/domEditingTypes";
import {
  applyStudioBoxSizeDraft,
  captureStudioBoxSize,
  restoreStudioBoxSize,
} from "../components/editor/manualEdits";
import { studioApiFetch } from "../utils/studioApiFetch";
import { sealedResizeStartBox } from "../components/editor/resizeStartBox";
import { drawPreviewDraft, endPreviewDraft } from "../components/editor/previewDrafts";
import { parseElementHandle } from "./handles";
import { toolFailure, toolOk } from "./toolResult";
import { useFileManagerContext } from "../contexts/FileManagerContext";
import type { TimelineElement } from "../player";

type ResizeCommit = (
  selection: DomEditSelection,
  next: { width: number; height: number },
  offset?: { x: number; y: number },
  restore?: () => void,
) => Promise<void | import("../utils/previewFeatureUsage").GeometryCommitResult>;

export async function resizeSelectionFromAgent(
  selection: DomEditSelection,
  next: { width: number; height: number },
  commit: ResizeCommit,
): Promise<void | import("../utils/previewFeatureUsage").GeometryCommitResult> {
  const element = selection.element;
  const pending = sealedResizeStartBox(element);
  const startBox = pending && (await pending);
  const previous = captureStudioBoxSize(element);
  drawPreviewDraft(element, { size: applyStudioBoxSizeDraft(element, next, startBox) });
  const result = await commit(selection, next, undefined, () => {
    restoreStudioBoxSize(element, previous);
  });
  endPreviewDraft(element, "keep");
  return result;
}

/**
 * Mounts Studio's WebMCP tool surface. Renders nothing.
 *
 * Lives inside `EditorShell` rather than `App` for two reasons: the DomEdit
 * contexts are only readable below `DomEditProvider`, which `App` renders, and
 * `App.tsx` sits three lines under the 600-line cap.
 *
 * The player store is read IMPERATIVELY through `getState()` rather than
 * subscribed to. Subscribing to `currentTime` would re-render this component on
 * every animation frame during playback for a value nothing here displays.
 */
export function StudioAgentTools({
  onFileDrop,
}: {
  onFileDrop: (
    files: File[],
    placement?: Pick<TimelineElement, "start" | "track">,
  ) => Promise<void> | void;
}) {
  const { projectId, activeCompPath, editHistory, writeBlockedReason, handleUndo, handleRedo } =
    useStudioShellContext();
  const timelineEdit = useTimelineEditContextOptional();
  const { uploadProjectFiles } = useFileManagerContext();
  const {
    domEditSelection,
    activeGroupElement,
    selectedGsapAnimations,
    gsapMultipleTimelines,
    gsapUnsupportedTimelinePattern,
  } = useDomEditSelectionContext();
  const {
    previewIframeRef,
    buildDomSelectionFromTarget,
    applyDomSelection,
    handleDomTextCommitForSelection,
    handleDomStyleCommitForSelection,
    handleDomPathOffsetCommit,
    handleDomBoxSizeCommit,
    handleDomRotationCommit,
    handleGsapAddAnimation,
    handleGsapUpdateMeta,
    handleGsapAddKeyframeBatch,
    handleGsapDeleteAnimation,
    getGsapAnimationsForSelection,
  } = useDomEditActionsContext();

  useEffect(() => {
    studioEditLifecycle.activateProject(projectId);
    return () => studioEditLifecycle.reset();
  }, [projectId]);

  const preview = useMemo(
    () => agentPreview(() => previewIframeRef.current, activeCompPath),
    [previewIframeRef, activeCompPath],
  );

  useEffect(() => {
    window.__hyperframesImportMedia = async (files: File[], addToTimeline = false) => {
      if (!addToTimeline) return uploadProjectFiles(files);
      let player = usePlayerStore.getState();
      for (
        let attempt = 0;
        attempt < 20 && player.elements.length === 0 && player.duration === 0;
        attempt += 1
      ) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        player = usePlayerStore.getState();
      }
      const beforeCount = player.elements.length;
      const start = Math.max(
        player.duration,
        ...player.elements.map((element) => element.start + element.duration),
      );
      await onFileDrop(files, { start, track: 0 });
      player = usePlayerStore.getState();
      for (let attempt = 0; attempt < 20 && player.elements.length <= beforeCount; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        player = usePlayerStore.getState();
      }
      const afterCount = player.elements.length;
      if (afterCount <= beforeCount) {
        throw new Error("Media was uploaded but could not be added to the timeline.");
      }
      return files.map((file) => file.name);
    };
    return () => {
      delete window.__hyperframesImportMedia;
    };
  }, [onFileDrop, uploadProjectFiles]);

  const getSnapshot = useCallback(async (): Promise<StudioLookSnapshot> => {
    const player = usePlayerStore.getState();
    return {
      projectId,
      compositionPath: activeCompPath,
      currentTime: player.currentTime,
      duration: player.duration,
      isPlaying: player.isPlaying,
      elements: player.elements,
      scene: await preview.scene(activeGroupElement),
      selection: domEditSelection,
      selectionAnimationCount: selectedGsapAnimations.length,
      history: {
        canUndo: editHistory.canUndo,
        canRedo: editHistory.canRedo,
        undoLabel: editHistory.undoLabel ?? null,
        redoLabel: editHistory.redoLabel ?? null,
      },
    };
  }, [
    projectId,
    activeCompPath,
    domEditSelection,
    activeGroupElement,
    selectedGsapAnimations,
    editHistory,
    preview,
  ]);

  const deps = useMemo<StudioAgentToolsDeps>(
    () => ({
      getSnapshot,
      trimClip: async ({ handle, start, duration, playbackStart }) => {
        if (typeof handle !== "string" || typeof duration !== "number" || duration <= 0)
          return toolFailure("invalid", "handle and positive duration are required");
        const parsed = parseElementHandle(handle);
        const element = usePlayerStore
          .getState()
          .elements.find(
            (candidate) =>
              parsed &&
              (candidate.hfId === parsed.value ||
                candidate.domId === parsed.value ||
                candidate.id === parsed.value),
          );
        if (!element) return toolFailure("invalid", "No timeline clip matched that handle");
        if (!timelineEdit.onResizeElement)
          return toolFailure("blocked", "Timeline editing is unavailable");
        const before = { start: element.start, duration: element.duration };
        await timelineEdit.onResizeElement(element, {
          start: typeof start === "number" ? start : element.start,
          duration,
          playbackStart: typeof playbackStart === "number" ? playbackStart : element.playbackStart,
        });
        return toolOk({
          changed: true,
          before,
          after: { start: typeof start === "number" ? start : element.start, duration },
        });
      },
      splitClip: async ({ handle, time }) => {
        const parsed = typeof handle === "string" ? parseElementHandle(handle) : null;
        const element = usePlayerStore
          .getState()
          .elements.find(
            (candidate) =>
              parsed &&
              (candidate.hfId === parsed.value ||
                candidate.domId === parsed.value ||
                candidate.id === parsed.value),
          );
        if (!element || typeof time !== "number" || !timelineEdit.onRazorSplit)
          return toolFailure("invalid", "clip handle, split time, or split callback is invalid");
        if (time <= element.start || time >= element.start + element.duration)
          return toolFailure("invalid", "split time must be inside the clip");
        await timelineEdit.onRazorSplit(element, time);
        return toolOk({ changed: true, splitTime: time });
      },
      moveClip: async ({ handle, start, track }) => {
        const parsed = typeof handle === "string" ? parseElementHandle(handle) : null;
        const element = usePlayerStore
          .getState()
          .elements.find(
            (candidate) =>
              parsed &&
              (candidate.hfId === parsed.value ||
                candidate.domId === parsed.value ||
                candidate.id === parsed.value),
          );
        if (!element || typeof start !== "number" || !timelineEdit.onMoveElement)
          return toolFailure("invalid", "clip handle, start, or move callback is invalid");
        await timelineEdit.onMoveElement(element, {
          start,
          track: typeof track === "number" ? track : element.track,
        });
        return toolOk({
          changed: true,
          start,
          track: typeof track === "number" ? track : element.track,
        });
      },
      deleteClip: async ({ handle }) => {
        const parsed = typeof handle === "string" ? parseElementHandle(handle) : null;
        const element = usePlayerStore
          .getState()
          .elements.find(
            (candidate) =>
              parsed &&
              (candidate.hfId === parsed.value ||
                candidate.domId === parsed.value ||
                candidate.id === parsed.value),
          );
        if (!element || !timelineEdit.onDeleteElementOnly)
          return toolFailure("invalid", "clip handle or delete callback is invalid");
        await timelineEdit.onDeleteElementOnly(element);
        return toolOk({ changed: true, undoable: true });
      },
      undo: async () => {
        if (!editHistory.canUndo) return toolFailure("blocked", "There is no edit to undo");
        await handleUndo();
        return toolOk({ changed: true, action: "undo" });
      },
      redo: async () => {
        if (!editHistory.canRedo) return toolFailure("blocked", "There is no edit to redo");
        await handleRedo();
        return toolOk({ changed: true, action: "redo" });
      },
      preview,
      buildSelection: (element) => buildDomSelectionFromTarget(element, { exactTarget: true }),
      applySelection: (selection) => applyDomSelection(selection, { revealPanel: true }),
      requestSeek: (time) => usePlayerStore.getState().requestSeek(time),
      readPlayhead: () => {
        const player = usePlayerStore.getState();
        return {
          currentTime: player.currentTime,
          duration: player.duration,
          isPlaying: player.isPlaying,
        };
      },
      getProjectId: () => projectId,
      getCompositionPath: () => activeCompPath,
      // HEAD, not GET: the tool only needs to know the frame renders. Pulling
      // the PNG here would download it once for nothing, since the agent
      // fetches the URL itself.
      probeFrame: async (url) => {
        try {
          const response = await studioApiFetch(url, { method: "HEAD" });
          return { ok: response.ok, status: response.status };
        } catch {
          return { ok: false, status: 0 };
        }
      },
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      getCurrentSelection: () => domEditSelection,
      getWriteBlockedReason: () => writeBlockedReason,
      setText: (selection, value, fieldKey) =>
        handleDomTextCommitForSelection(selection, value, fieldKey),
      setStyle: (selection, property, value) =>
        handleDomStyleCommitForSelection(selection, property, value),
      // Measured, not authored: the tool compares this before and after to
      // tell a real change from a handler that did nothing and resolved.
      readNow: preview.readNow,
      moveTo: async (selection, next) => {
        // The editor commit accepts a drag offset; studio_transform accepts an
        // absolute box position. Keep GSAP's route for animated elements so
        // their authored motion remains the source of truth.
        const current = (await preview.readNow(selection)).box;
        const animations = await getGsapAnimationsForSelection(selection);
        return handleDomPathOffsetCommit(selection, dragOffsetForAbsoluteMove(current, next), {
          plainTranslate: animations.length === 0,
        });
      },
      resizeTo: (selection, next) =>
        resizeSelectionFromAgent(selection, next, handleDomBoxSizeCommit),
      rotateTo: (selection, next) => handleDomRotationCommit(selection, next),
      addAnimation: (selection, method, preset, duration, stagger) =>
        handleGsapAddAnimation(method, selection, preset, duration, stagger),
      updateAnimation: (selection, animationId, updates) =>
        handleGsapUpdateMeta(animationId, updates, selection),
      addKeyframe: (selection, animationId, percent, properties) =>
        handleGsapAddKeyframeBatch(animationId, percent, properties, undefined, selection),
      deleteAnimation: (selection, animationId) =>
        handleGsapDeleteAnimation(animationId, selection),
      getAnimationsForSelection: async (selection) =>
        await getGsapAnimationsForSelection(selection),
      getGsapDiagnostics: async (selection) => {
        const isCurrentSelection =
          selection === undefined || domEditSelection?.element === selection.element;
        return {
          animations: selection
            ? await getGsapAnimationsForSelection(selection)
            : selectedGsapAnimations,
          multipleTimelines: isCurrentSelection && gsapMultipleTimelines,
          unsupportedTimelinePattern: isCurrentSelection && gsapUnsupportedTimelinePattern,
        };
      },
    }),
    [
      getSnapshot,
      preview,
      buildDomSelectionFromTarget,
      applyDomSelection,
      projectId,
      activeCompPath,
      writeBlockedReason,
      handleDomTextCommitForSelection,
      handleDomStyleCommitForSelection,
      handleDomPathOffsetCommit,
      handleDomBoxSizeCommit,
      handleDomRotationCommit,
      handleGsapAddAnimation,
      handleGsapUpdateMeta,
      handleGsapAddKeyframeBatch,
      handleGsapDeleteAnimation,
      getGsapAnimationsForSelection,
      domEditSelection,
      selectedGsapAnimations,
      gsapMultipleTimelines,
      gsapUnsupportedTimelinePattern,
      timelineEdit,
      editHistory.canRedo,
      editHistory.canUndo,
      handleUndo,
      handleRedo,
    ],
  );

  useStudioAgentTools(deps);
  return null;
}
