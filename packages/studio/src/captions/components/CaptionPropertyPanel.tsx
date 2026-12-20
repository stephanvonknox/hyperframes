import { memo, useCallback, useRef, useState } from "react";
import { previewFrameOpaque } from "../../player/lib/previewChannel";
import { useCaptionStore } from "../store";
import { buildCaptionModel } from "../parser";
import { exportSubtitleFile, parseSubtitleFile } from "../subtitleFormats";
import type { CaptionStyle } from "../types";
import { CaptionAnimationPanel } from "./CaptionAnimationPanel";
import { Section, Row, NumberField } from "./shared";
import {
  findCaptionWord,
  frameWordTransform,
  getOrCreateWrapper,
  getWordEl,
  readGsapTransform,
  writeTransform,
} from "./CaptionOverlayUtils";

/** True when the given style key differs across the selected segments. */
function isMixedValue(
  model: { segments: Map<string, { style: Partial<CaptionStyle> }> } | null,
  selectedSegmentIds: Set<string>,
  key: "x" | "y" | "scaleX" | "rotation",
  fallback: number,
): boolean {
  if (!model || selectedSegmentIds.size < 2) return false;
  let first: number | undefined;
  let seen = false;
  for (const segId of selectedSegmentIds) {
    const v = model.segments.get(segId)?.style[key] ?? fallback;
    if (!seen) {
      first = v;
      seen = true;
    } else if (v !== first) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

interface CaptionPropertyPanelProps {
  iframeRef: React.RefObject<HTMLIFrameElement | null>;
}

export const CaptionPropertyPanel = memo(function CaptionPropertyPanel({
  iframeRef,
}: CaptionPropertyPanelProps) {
  const model = useCaptionStore((s) => s.model);
  const selectedSegmentIds = useCaptionStore((s) => s.selectedSegmentIds);
  const selectedGroupId = useCaptionStore((s) => s.selectedGroupId);
  const updateSelectedStyle = useCaptionStore((s) => s.updateSelectedStyle);
  const updateGroupStyle = useCaptionStore((s) => s.updateGroupStyle);
  const setModel = useCaptionStore((s) => s.setModel);
  const subtitleFileRef = useRef<HTMLInputElement>(null);

  const [activeTab, setActiveTab] = useState<"style" | "animation">("style");

  // Resolve effective style for the first selected segment
  const firstSegmentId = selectedSegmentIds.size > 0 ? [...selectedSegmentIds][0] : undefined;
  const firstSegment = model?.segments.get(firstSegmentId ?? "");

  const importSubtitles = useCallback(
    async (file: File | undefined) => {
      if (!file || !model) return;
      const words = parseSubtitleFile(await file.text());
      if (words.length === 0) {
        window.alert("No valid SRT or WebVTT subtitle cues were found.");
        return;
      }
      setModel(
        buildCaptionModel(words, {
          width: model.width,
          height: model.height,
          duration: model.duration,
          wordsPerGroup: 1,
        }),
      );
    },
    [model, setModel],
  );

  const downloadSubtitles = useCallback(
    (format: "srt" | "vtt") => {
      if (!model) return;
      const cues = model.groupOrder.flatMap((groupId) => {
        const group = model.groups.get(groupId);
        const segments =
          group?.segmentIds
            .map((id) => model.segments.get(id))
            .filter((segment) => segment !== undefined) ?? [];
        if (segments.length === 0) return [];
        return [
          {
            text: segments.map((segment) => segment.text).join(" "),
            start: Math.min(...segments.map((segment) => segment.start)),
            end: Math.max(...segments.map((segment) => segment.end)),
          },
        ];
      });
      const blob = new Blob([exportSubtitleFile(cues, format)], {
        type: format === "srt" ? "application/x-subrip" : "text/vtt",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `subtitles.${format}`;
      link.click();
      URL.revokeObjectURL(url);
    },
    [model],
  );

  // Find the group that owns the first segment
  let ownerGroupId: string | null = null;
  if (model && firstSegmentId) {
    for (const gid of model.groupOrder) {
      const group = model.groups.get(gid);
      if (group && group.segmentIds.includes(firstSegmentId)) {
        ownerGroupId = gid;
        break;
      }
    }
  }

  const groupStyle = ownerGroupId ? model?.groups.get(ownerGroupId)?.style : undefined;
  const segmentOverrides = firstSegment?.style ?? {};

  // Merge group style with segment overrides for display
  const effectiveStyle: Partial<CaptionStyle> = {
    ...groupStyle,
    ...segmentOverrides,
  };

  /**
   * Apply a CSS style change to selected word elements in the iframe DOM in real time.
   * Maps CaptionStyle property names to CSS properties.
   */
  const applyToIframeDom = useCallback(
    (updates: Partial<CaptionStyle>) => {
      const iframe = iframeRef.current;
      if (!iframe || !model) return;
      if (previewFrameOpaque(iframe)) {
        const parts = {
          x: updates.x,
          y: updates.y,
          scale: updates.scaleX,
          rotation: updates.rotation,
        };
        const set = Object.fromEntries(Object.entries(parts).filter(([, v]) => v !== undefined));
        if (Object.keys(set).length === 0) return;
        for (const segId of selectedSegmentIds) {
          const word = findCaptionWord(model, segId);
          if (word) void frameWordTransform(iframe, { ...word, set });
        }
        return;
      }
      const win = iframe.contentWindow;
      if (!win) return;
      const { x, y, scaleX, rotation } = updates;
      if (x === undefined && y === undefined && scaleX === undefined && rotation === undefined)
        return;
      for (const segId of selectedSegmentIds) {
        const word = findCaptionWord(model, segId);
        const el = word && getWordEl(iframe, word.group, word.word);
        if (!el) continue;
        const now = readGsapTransform(getOrCreateWrapper(el), win);
        writeTransform(
          el,
          win,
          x ?? now.x,
          y ?? now.y,
          scaleX ?? now.scale,
          rotation ?? now.rotation,
        );
      }
    },
    [iframeRef, model, selectedSegmentIds],
  );

  // All hooks must be called before any early return
  const handleStyleChange = useCallback(
    (updates: Partial<CaptionStyle>) => {
      if (selectedGroupId) {
        updateGroupStyle(selectedGroupId, updates);
      } else {
        updateSelectedStyle(updates);
      }
      applyToIframeDom(updates);
    },
    [selectedGroupId, updateGroupStyle, updateSelectedStyle, applyToIframeDom],
  );

  // Empty state — after all hooks
  if (selectedSegmentIds.size === 0) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="shrink-0 border-b border-neutral-800 p-2">
          <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-neutral-500">
            Subtitle files
          </div>
          <div className="flex gap-1">
            <button
              type="button"
              className="rounded border border-neutral-700 px-2 py-1 text-[11px] text-neutral-300 hover:bg-neutral-800"
              onClick={() => subtitleFileRef.current?.click()}
            >
              Import SRT/VTT
            </button>
            <button
              type="button"
              className="rounded border border-neutral-700 px-2 py-1 text-[11px] text-neutral-300 hover:bg-neutral-800"
              onClick={() => downloadSubtitles("srt")}
            >
              Export SRT
            </button>
            <button
              type="button"
              className="rounded border border-neutral-700 px-2 py-1 text-[11px] text-neutral-300 hover:bg-neutral-800"
              onClick={() => downloadSubtitles("vtt")}
            >
              Export VTT
            </button>
            <input
              ref={subtitleFileRef}
              type="file"
              accept=".srt,.vtt,text/vtt,application/x-subrip"
              className="hidden"
              onChange={(event) => {
                void importSubtitles(event.currentTarget.files?.[0]);
                event.currentTarget.value = "";
              }}
            />
          </div>
          <p className="mt-1 text-[10px] text-neutral-600">
            Import replaces the current caption composition.
          </p>
        </div>
        <div className="flex flex-1 items-center justify-center px-4 text-center">
          <p className="text-xs text-neutral-500">Select caption words to edit their style</p>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Derived style values with fallbacks
  // ---------------------------------------------------------------------------

  const x = effectiveStyle.x ?? 0;
  const y = effectiveStyle.y ?? 0;
  const rotation = effectiveStyle.rotation ?? 0;
  const scaleX = effectiveStyle.scaleX ?? 1;

  const xMixed = isMixedValue(model, selectedSegmentIds, "x", 0);
  const yMixed = isMixedValue(model, selectedSegmentIds, "y", 0);
  const scaleMixed = isMixedValue(model, selectedSegmentIds, "scaleX", 1);
  const rotationMixed = isMixedValue(model, selectedSegmentIds, "rotation", 0);

  // Count label
  const countLabel = selectedSegmentIds.size === 1 ? "1 word" : `${selectedSegmentIds.size} words`;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="shrink-0 border-b border-neutral-800 p-2">
        <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-neutral-500">
          Subtitle files
        </div>
        <div className="flex gap-1">
          <button
            type="button"
            className="rounded border border-neutral-700 px-2 py-1 text-[11px] text-neutral-300 hover:bg-neutral-800"
            onClick={() => subtitleFileRef.current?.click()}
          >
            Import SRT/VTT
          </button>
          <button
            type="button"
            className="rounded border border-neutral-700 px-2 py-1 text-[11px] text-neutral-300 hover:bg-neutral-800"
            onClick={() => downloadSubtitles("srt")}
          >
            Export SRT
          </button>
          <button
            type="button"
            className="rounded border border-neutral-700 px-2 py-1 text-[11px] text-neutral-300 hover:bg-neutral-800"
            onClick={() => downloadSubtitles("vtt")}
          >
            Export VTT
          </button>
          <input
            ref={subtitleFileRef}
            type="file"
            accept=".srt,.vtt,text/vtt,application/x-subrip"
            className="hidden"
            onChange={(event) => {
              void importSubtitles(event.currentTarget.files?.[0]);
              event.currentTarget.value = "";
            }}
          />
        </div>
        <p className="mt-1 text-[10px] text-neutral-600">
          Import replaces the current caption composition.
        </p>
      </div>
      {/* Header */}
      <div className="px-3 py-2 border-b border-neutral-800 shrink-0">
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-2xs text-neutral-500">{countLabel}</span>
        </div>
        {/* Tab switcher */}
        <div className="flex gap-1" role="tablist" aria-label="Caption editing tabs">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "style"}
            onClick={() => setActiveTab("style")}
            className={[
              "flex-1 py-0.5 rounded-sm text-2xs font-medium transition-colors",
              activeTab === "style"
                ? "bg-studio-accent/20 text-accent-ink border border-studio-accent/50"
                : "text-neutral-500 border border-neutral-800 hover:text-neutral-300 hover:border-neutral-600",
            ].join(" ")}
          >
            Style
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "animation"}
            onClick={() => setActiveTab("animation")}
            className={[
              "flex-1 py-0.5 rounded-sm text-2xs font-medium transition-colors",
              activeTab === "animation"
                ? "bg-studio-accent/20 text-accent-ink border border-studio-accent/50"
                : "text-neutral-500 border border-neutral-800 hover:text-neutral-300 hover:border-neutral-600",
            ].join(" ")}
          >
            Animation
          </button>
        </div>
      </div>

      {/* Animation tab */}
      {activeTab === "animation" && <CaptionAnimationPanel />}

      {/* Style tab — Transform only */}
      {activeTab === "style" && (
        <div className="flex-1 overflow-y-auto px-3 py-2">
          <Section label="Position">
            <Row label="X">
              <NumberField
                value={x}
                mixed={xMixed}
                ariaLabel="X position"
                onCommit={(v) => handleStyleChange({ x: v })}
              />
            </Row>
            <Row label="Y">
              <NumberField
                value={y}
                mixed={yMixed}
                ariaLabel="Y position"
                onCommit={(v) => handleStyleChange({ y: v })}
              />
            </Row>
          </Section>

          <Section label="Transform">
            <Row label="Scale">
              <NumberField
                value={scaleX}
                mixed={scaleMixed}
                step={0.1}
                ariaLabel="Scale"
                onCommit={(v) => handleStyleChange({ scaleX: v, scaleY: v })}
              />
            </Row>
            <Row label="Rotation">
              <NumberField
                value={rotation}
                mixed={rotationMixed}
                ariaLabel="Rotation"
                onCommit={(v) => handleStyleChange({ rotation: v })}
              />
            </Row>
          </Section>
        </div>
      )}
    </div>
  );
});
