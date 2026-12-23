import type { Dispatch, SetStateAction } from "react";
import { ChatCircleDots, CircleNotch, PaperPlaneTilt, X } from "@phosphor-icons/react";
import { rollbackChatProject, type ChatProjectSnapshot } from "./chatEditTransaction";
import { ChatMediaImportInput, type ChatMediaImportOutcome } from "./ChatMediaImportInput";

interface Message {
  role: "user" | "assistant";
  text: string;
}

interface Continuation {
  text: string;
  addUserMessage?: boolean;
  allowDuringImport?: boolean;
  projectBaseline?: ChatProjectSnapshot;
}

interface StudioChatbotPanelProps {
  open: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  messages: Message[];
  setMessages: Dispatch<SetStateAction<Message[]>>;
  isWorking: boolean;
  workStatus: string;
  isImporting: boolean;
  importPending: boolean;
  importToTimeline: boolean;
  setImportToTimeline: Dispatch<SetStateAction<boolean>>;
  pendingImportInstruction: string;
  setImportPending: Dispatch<SetStateAction<boolean>>;
  setIsImporting: Dispatch<SetStateAction<boolean>>;
  setWorkStatus: Dispatch<SetStateAction<string>>;
  setPendingImportInstruction: Dispatch<SetStateAction<string>>;
  sendInstruction: (continuation?: Continuation) => Promise<void>;
  runMotionReview: () => Promise<void>;
  createMotionGraphic: (() => Promise<void>) | null;
}

export function StudioChatbotPanel(props: StudioChatbotPanelProps) {
  const {
    open,
    setOpen,
    draft,
    setDraft,
    messages,
    setMessages,
    isWorking,
    workStatus,
    isImporting,
    importPending,
    importToTimeline,
    setImportToTimeline,
    pendingImportInstruction,
    setImportPending,
    setIsImporting,
    setWorkStatus,
    setPendingImportInstruction,
    sendInstruction,
    runMotionReview,
    createMotionGraphic,
  } = props;
  return (
    <div className="pointer-events-auto fixed bottom-5 right-5 z-[100]">
      {open && (
        <div className="mb-3 flex w-[min(360px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-[#d8d5d0] !bg-white text-[#292725] shadow-[0_16px_40px_rgba(0,0,0,.18)] dark:border-neutral-700 dark:!bg-neutral-900 dark:!text-neutral-100">
          <div className="flex items-center justify-between border-b border-[#e6e2dc] !bg-white px-4 py-3 dark:border-neutral-700 dark:!bg-neutral-900">
            <div>
              <p className="!m-0 text-sm font-semibold !text-[#292725] dark:!text-neutral-100">
                Studio assistant
              </p>
              <p className="!m-0 text-xs !text-[#716d67] dark:!text-neutral-400">
                Tell your agent what to change
              </p>
            </div>
            <button
              type="button"
              className="rounded-lg !p-1.5 !text-[#716d67] hover:!bg-[#f1efeb] dark:hover:!bg-neutral-800"
              onClick={() => setOpen(false)}
              aria-label="Close assistant"
            >
              <X size={18} />
            </button>
          </div>
          <div className="flex max-h-64 flex-col gap-2 overflow-y-auto !bg-[#faf9f7] p-3 dark:!bg-neutral-950">
            {messages.length === 0 && (
              <p className="!m-0 rounded-xl !bg-[#f0eeea] !p-3 text-xs !text-[#5f5a54] dark:!bg-neutral-800 dark:!text-neutral-300">
                Ask for a visual change, timeline edit, or bug fix.
              </p>
            )}
            {messages.map((message, index) => (
              <div
                key={`${message.role}-${index}`}
                className={`max-w-[90%] whitespace-pre-wrap rounded-xl px-3 py-2 text-xs ${message.role === "user" ? "self-end !bg-[#6d28d9] !text-white" : "self-start !bg-[#f0eeea] !text-[#292725] dark:!bg-neutral-800 dark:!text-neutral-100"}`}
              >
                {message.text}
              </div>
            ))}
            {(isWorking || isImporting) && (
              <div
                className="flex items-center gap-2 self-start rounded-xl !bg-violet-50 px-3 py-2 text-xs !text-violet-800 dark:!bg-violet-950 dark:!text-violet-200"
                role="status"
                aria-live="polite"
              >
                <CircleNotch size={14} className="animate-spin" aria-hidden="true" />
                {isImporting ? workStatus : workStatus || "Working…"}
              </div>
            )}
          </div>
          <form
            className="flex gap-2 border-t border-[#e6e2dc] !bg-white p-3 dark:border-neutral-700 dark:!bg-neutral-900"
            onSubmit={(event) => {
              event.preventDefault();
              void sendInstruction();
            }}
          >
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="What should change?"
              className="min-w-0 flex-1 rounded-xl border border-[#d8d5d0] !bg-white !px-3 !py-2 text-xs !text-[#292725] !outline-none placeholder:!text-[#8b867f] focus:!border-violet-500 dark:border-neutral-700 dark:!bg-neutral-800 dark:!text-neutral-100"
              aria-label="Instruction"
            />
            <button
              type="submit"
              className="rounded-xl !bg-violet-600 !p-2 !text-white disabled:opacity-40"
              disabled={!draft.trim() || isWorking || isImporting}
              aria-label="Send instruction"
            >
              <PaperPlaneTilt size={17} weight="fill" />
            </button>
          </form>
          <button
            type="button"
            className="mx-3 mb-2 self-start rounded-lg border border-[#d8d5d0] px-3 py-1.5 text-xs font-medium text-[#514c46] hover:bg-[#f1efeb] disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800"
            disabled={isWorking || isImporting}
            onClick={() => void runMotionReview()}
          >
            Review motion across video
          </button>
          {createMotionGraphic && (
            <button
              type="button"
              className="mx-3 mb-2 self-start rounded-lg !bg-violet-600 px-3 py-1.5 text-xs font-medium !text-white disabled:opacity-50"
              disabled={isWorking || isImporting}
              onClick={() => void createMotionGraphic()}
            >
              Create reviewed motion graphic
            </button>
          )}
          {!importPending && (
            <button
              type="button"
              className="mx-3 mb-2 self-start rounded-lg border border-[#d8d5d0] px-3 py-1.5 text-xs font-medium text-[#514c46] hover:bg-[#f1efeb] disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800"
              disabled={isWorking || isImporting}
              onClick={() => {
                setImportToTimeline(true);
                setPendingImportInstruction(draft.trim());
                setImportPending(true);
              }}
            >
              Upload video to preview and edit
            </button>
          )}
          {importPending && (
            <ChatMediaImportInput
              addToTimeline={importToTimeline}
              disabled={isImporting}
              originalInstruction={pendingImportInstruction}
              onStart={() => {
                setImportPending(false);
                setIsImporting(true);
              }}
              onStatus={setWorkStatus}
              onFinish={() => {
                setIsImporting(false);
                setWorkStatus("");
              }}
              onComplete={async (outcome: ChatMediaImportOutcome) => {
                const { uploaded, sourceReview, sourceReviewError, uploadError, projectBaseline } =
                  outcome;
                if (uploadError || !uploaded.length) {
                  const rollback = projectBaseline
                    ? await rollbackChatProject(
                        window.__hyperframesStudioTools ?? [],
                        projectBaseline,
                      )
                    : null;
                  setMessages((current) => [
                    ...current,
                    {
                      role: "assistant",
                      text: `${uploadError || "Upload did not complete."}${rollback ? ` ${rollback.message}` : ""}`,
                    },
                  ]);
                  return;
                }
                if (sourceReviewError) {
                  const rollback = projectBaseline
                    ? await rollbackChatProject(
                        window.__hyperframesStudioTools ?? [],
                        projectBaseline,
                      )
                    : null;
                  setMessages((current) => [
                    ...current,
                    {
                      role: "assistant",
                      text: `Visual source review failed (${sourceReviewError}); I have not made an edit based on unseen footage.${rollback ? ` ${rollback.message}` : ""}`,
                    },
                  ]);
                  setPendingImportInstruction("");
                  return;
                }
                const originalRequest = pendingImportInstruction;
                setPendingImportInstruction("");
                const survey = sourceReview
                  ? `\n\nFull-source visual survey (${sourceReview.duration.toFixed(1)} seconds; ${sourceReview.timestamps.length} evenly spaced frames; audio not analyzed):\n${sourceReview.analysis}`
                  : "";
                if (importToTimeline && originalRequest) {
                  await sendInstruction({
                    text: `Continue the user's original request: ${originalRequest}${survey}\n\nThe user just uploaded these assets: ${uploaded.join(", ")}. They were added to the active timeline at the end. Inspect the active project, identify the new clips by source filename, choose edit ranges based on the visual survey, and finish the requested edit while preserving existing work.`,
                    addUserMessage: false,
                    allowDuringImport: true,
                    projectBaseline,
                  });
                } else {
                  setMessages((current) => [
                    ...current,
                    { role: "assistant", text: `Imported ${uploaded.join(", ")}.` },
                  ]);
                }
              }}
            />
          )}
        </div>
      )}
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex items-center gap-2 rounded-full !border-0 !bg-[#6d28d9] !px-4 !py-3 text-sm font-semibold !text-white shadow-[0_8px_24px_rgba(76,29,149,.35)] transition hover:!bg-[#5b21b6]"
          aria-label="Open Studio assistant"
        >
          <ChatCircleDots size={20} weight="fill" />
          Assistant
        </button>
      )}
    </div>
  );
}
