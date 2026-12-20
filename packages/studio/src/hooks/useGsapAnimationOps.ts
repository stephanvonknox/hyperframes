import { useCallback } from "react";
import {
  serializeStudioFileMutation,
  type StudioProjectFileWriter,
} from "../utils/studioFileMutationCoordinator";
import type { Composition } from "@hyperframes/sdk";
import type { DomEditSelection } from "../components/editor/domEditingTypes";
import type { StudioMotionPreset } from "../components/editor/studioMotionTypes";
import { roundTo3 } from "../utils/rounding";
import {
  sdkGsapTweenPersist,
  sdkGsapDeleteAllForSelectorPersist,
  sdkAddWithKeyframesPersist,
  sdkReplaceWithKeyframesPersist,
  cutoverCommittedOrThrow,
  type CutoverDeps,
} from "../utils/sdkCutover";
import { ensureElementAddressable } from "./gsapScriptCommitHelpers";
import { idSelector } from "./gsapShared";
import { assignGsapTargetAutoIdIfNeeded } from "./useDomEditCommitsHelpers";
import type { CommitMutation, SafeGsapCommitMutation } from "./gsapScriptCommitTypes";

interface SdkAnimationDeps {
  sdkSession?: Composition | null;
  sdkDeps?: CutoverDeps | null;
}

interface GsapAnimationOpsParams extends SdkAnimationDeps {
  projectIdRef: React.MutableRefObject<string | null>;
  activeCompPath: string | null;
  commitMutation: CommitMutation;
  commitMutationSafely: SafeGsapCommitMutation;
  showToast: (message: string, tone?: "error" | "info") => void;
  writeProjectFile?: StudioProjectFileWriter;
}

export function useGsapAnimationOps({
  projectIdRef,
  activeCompPath,
  commitMutation,
  commitMutationSafely,
  showToast,
  sdkSession,
  sdkDeps,
  writeProjectFile,
}: GsapAnimationOpsParams) {
  const updateGsapMeta = useCallback(
    async (
      selection: DomEditSelection,
      animationId: string,
      updates: { duration?: number; ease?: string; easeEach?: string; position?: number },
    ) => {
      if (sdkSession && sdkDeps) {
        const targetPath = selection.sourceFile || activeCompPath || "index.html";
        const handled = await sdkGsapTweenPersist(
          targetPath,
          { kind: "set", animationId, properties: updates },
          sdkSession,
          sdkDeps,
          { label: "Edit GSAP animation", coalesceKey: `gsap:${animationId}:meta` },
        );
        if (cutoverCommittedOrThrow(handled)) return;
      }
      return commitMutationSafely(
        selection,
        { type: "update-meta", animationId, updates },
        { label: "Edit GSAP animation", coalesceKey: `gsap:${animationId}:meta`, softReload: true },
      );
    },
    [commitMutationSafely, activeCompPath, sdkSession, sdkDeps],
  );

  const deleteGsapAnimation = useCallback(
    async (selection: DomEditSelection, animationId: string) => {
      if (sdkSession && sdkDeps) {
        const targetPath = selection.sourceFile || activeCompPath || "index.html";
        const handled = await sdkGsapTweenPersist(
          targetPath,
          { kind: "remove", animationId },
          sdkSession,
          sdkDeps,
          { label: "Delete GSAP animation" },
        );
        if (cutoverCommittedOrThrow(handled)) return;
      }
      return commitMutationSafely(
        selection,
        { type: "delete", animationId, stripStudioEdits: true },
        { label: "Delete GSAP animation", softReload: true },
      );
    },
    [commitMutationSafely, activeCompPath, sdkSession, sdkDeps],
  );

  const deleteAllForSelector = useCallback(
    async (selection: DomEditSelection, targetSelector: string) => {
      if (sdkSession && sdkDeps) {
        const targetPath = selection.sourceFile || activeCompPath || "index.html";
        const handled = await sdkGsapDeleteAllForSelectorPersist(
          targetPath,
          targetSelector,
          sdkSession,
          sdkDeps,
          { label: "Delete all animations for element" },
        );
        if (cutoverCommittedOrThrow(handled)) return;
      }
      void commitMutation(
        selection,
        { type: "delete-all-for-selector", targetSelector },
        { label: "Delete all animations for element", softReload: true },
      );
    },
    [commitMutation, activeCompPath, sdkSession, sdkDeps],
  );

  // fallow-ignore-next-line complexity
  const addGsapAnimation = useCallback(
    // fallow-ignore-next-line complexity
    async (
      selection: DomEditSelection,
      method: "to" | "from" | "set" | "fromTo",
      _currentTime?: number,
      preset?: StudioMotionPreset,
      presetDuration?: number,
      presetStagger?: number,
    ) => {
      const address = ensureElementAddressable(selection);
      let autoId = address.autoId;
      let selector = address.selector;
      if (
        preset &&
        (presetStagger ?? 0) > 0 &&
        !selection.id &&
        selection.selector?.startsWith(".")
      ) {
        try {
          if (selection.element.ownerDocument.querySelectorAll(selection.selector).length > 1) {
            selector = selection.selector;
            autoId = undefined;
          }
        } catch {
          // Keep the unique selector from ensureElementAddressable for invalid selectors.
        }
      }

      if (autoId) {
        const pid = projectIdRef.current;
        if (!pid) return;
        const targetPath = selection.sourceFile || activeCompPath || "index.html";
        const assign = () =>
          assignGsapTargetAutoIdIfNeeded({
            projectId: pid,
            targetPath,
            selection,
            autoId,
            showToast,
          });
        const savedId = await (writeProjectFile
          ? serializeStudioFileMutation(writeProjectFile, targetPath, assign)
          : assign());
        if (!savedId) return;
        selection.element.setAttribute("id", savedId);
        selector = idSelector(savedId);
      }

      const elStart = Number.parseFloat(selection.dataAttributes?.start ?? "0") || 0;
      const elDuration = Number.parseFloat(selection.dataAttributes?.duration ?? "1") || 1;
      const position = roundTo3(elStart);
      const duration = roundTo3(
        preset ? Math.min(Math.max(0.2, presetDuration ?? 0.6), elDuration) : elDuration,
      );
      const toDefaults: Record<string, Record<string, number>> = {
        from: { opacity: 0 },
        to: { x: 0, y: 0, opacity: 1 },
        set: { opacity: 1 },
        fromTo: { x: 0, y: 0, opacity: 1 },
      };
      const presetValues: Record<
        StudioMotionPreset,
        { from: Record<string, number>; to: Record<string, number>; ease: string }
      > = {
        "fade-up": {
          from: { y: 28, opacity: 0 },
          to: { y: 0, opacity: 1 },
          ease: "expo.out",
        },
        "slide-left": {
          from: { x: 36, opacity: 0 },
          to: { x: 0, opacity: 1 },
          ease: "power4.out",
        },
        "scale-pop": {
          from: { scale: 0.9, opacity: 0 },
          to: { scale: 1, opacity: 1 },
          ease: "back.out(1.2)",
        },
        "rotate-in": {
          from: { rotation: -7, scale: 0.96, opacity: 0 },
          to: { rotation: 0, scale: 1, opacity: 1 },
          ease: "power3.out",
        },
      };
      const motion = preset ? presetValues[preset] : undefined;
      const properties = { ...(motion?.to ?? toDefaults[method] ?? { opacity: 1 }) };
      const ease = motion?.ease ?? "power2.out";
      const stagger =
        preset && selector.startsWith(".") ? Math.min(0.5, Math.max(0, presetStagger ?? 0)) : 0;
      if (stagger > 0) properties.stagger = stagger;
      const fromProperties = motion?.from ?? (method === "fromTo" ? { opacity: 0 } : undefined);
      const label = preset
        ? `Add ${preset.replaceAll("-", " ")} motion`
        : `Add GSAP ${method} animation`;

      // After an id write (autoId) the SDK session has not reloaded the file yet,
      // so persisting its serialization would drop the new id.
      if (!autoId && selection.hfId && sdkSession && sdkDeps) {
        const targetPath = selection.sourceFile || activeCompPath || "index.html";
        const spec = {
          method,
          position,
          ...(method !== "set" ? { duration, ease } : {}),
          properties,
          ...(fromProperties ? { fromProperties } : {}),
        };
        const handled = await sdkGsapTweenPersist(
          targetPath,
          { kind: "add", target: selection.hfId, spec },
          sdkSession,
          sdkDeps,
          { label },
        );
        if (cutoverCommittedOrThrow(handled)) return;
      }

      await commitMutation(
        selection,
        {
          type: "add",
          targetSelector: selector,
          method,
          position,
          duration: method === "set" ? undefined : duration,
          ease: method === "set" ? undefined : ease,
          properties,
          fromProperties,
        },
        { label, softReload: true },
      );
    },
    [
      activeCompPath,
      commitMutation,
      projectIdRef,
      showToast,
      sdkSession,
      sdkDeps,
      writeProjectFile,
    ],
  );

  type KeyframeEntry = {
    percentage: number;
    properties: Record<string, number | string>;
    ease?: string;
    auto?: boolean;
  };

  const addWithKeyframes = useCallback(
    async (
      selection: DomEditSelection,
      targetSelector: string,
      position: number,
      duration: number,
      keyframes: KeyframeEntry[],
      ease?: string,
      label = "Add animation with keyframes",
    ) => {
      if (sdkSession && sdkDeps) {
        const targetPath = selection.sourceFile || activeCompPath || "index.html";
        const handled = await sdkAddWithKeyframesPersist(
          targetPath,
          targetSelector,
          position,
          duration,
          keyframes,
          ease,
          sdkSession,
          sdkDeps,
          { label },
        );
        if (cutoverCommittedOrThrow(handled)) return;
      }
      void commitMutation(
        selection,
        {
          type: "add-with-keyframes",
          targetSelector,
          position,
          duration,
          keyframes,
          ...(ease ? { ease } : {}),
        },
        { label, softReload: true },
      );
    },
    [commitMutation, activeCompPath, sdkSession, sdkDeps],
  );

  const replaceWithKeyframes = useCallback(
    async (
      selection: DomEditSelection,
      animationId: string,
      targetSelector: string,
      position: number,
      duration: number,
      keyframes: KeyframeEntry[],
      ease?: string,
      label = "Replace animation with keyframes",
    ) => {
      if (sdkSession && sdkDeps) {
        const targetPath = selection.sourceFile || activeCompPath || "index.html";
        const handled = await sdkReplaceWithKeyframesPersist(
          targetPath,
          animationId,
          targetSelector,
          position,
          duration,
          keyframes,
          ease,
          sdkSession,
          sdkDeps,
          { label },
        );
        if (cutoverCommittedOrThrow(handled)) return;
      }
      void commitMutation(
        selection,
        {
          type: "replace-with-keyframes",
          animationId,
          targetSelector,
          position,
          duration,
          keyframes,
          ...(ease ? { ease } : {}),
        },
        { label, softReload: true },
      );
    },
    [commitMutation, activeCompPath, sdkSession, sdkDeps],
  );

  return {
    updateGsapMeta,
    deleteGsapAnimation,
    deleteAllForSelector,
    addGsapAnimation,
    addWithKeyframes,
    replaceWithKeyframes,
  };
}
